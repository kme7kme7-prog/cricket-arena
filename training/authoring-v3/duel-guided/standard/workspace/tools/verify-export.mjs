import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Host-side intake: accept a submission ZIP or an exported directory, unpack it in a
// scratch area, then run the package's own verify-export. It never imports bot.js.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

function usage() {
  return [
    '用法:',
    '  node tools/verify-export.mjs <zipOrDir>',
    '  node tools/verify-export.mjs --entry <name>',
    '',
    '示例:',
    '  node tools/verify-export.mjs --entry my-bot',
    '  node tools/verify-export.mjs entries/my-bot/submissions/<sha>/my-bot-<sha12>.zip',
    '  node tools/verify-export.mjs entries/my-bot/submissions/<sha>/export',
  ].join('\n');
}

function parseArgs(argv) {
  const out = {positional: []};
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith('--')) {
      out.positional.push(raw);
      continue;
    }
    const body = raw.slice(2);
    if (body === 'help') {
      out.help = true;
      continue;
    }
    if (body.startsWith('entry=')) {
      out.entry = body.slice('entry='.length);
      continue;
    }
    if (body === 'entry') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--entry 后面需要作品代号\n' + usage());
      out.entry = value;
      i++;
      continue;
    }
    throw new Error('未知参数 ' + raw + '\n' + usage());
  }
  return out;
}

function latestInputForEntry(name) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name || '')) throw new Error('作品代号须为小写英文、数字或连字符');
  const entryDir = path.join(root, 'entries', name);
  const latestFile = path.join(entryDir, 'submissions', 'latest.json');
  if (!fs.existsSync(latestFile)) {
    throw new Error('找不到 entries/' + name + '/submissions/latest.json；请先运行 node tools/export.mjs --entry ' + name);
  }
  const latest = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
  const candidates = [];
  if (latest.zip) candidates.push(path.join(entryDir, ...String(latest.zip).split('/')));
  if (latest.export_dir) candidates.push(path.join(entryDir, ...String(latest.export_dir).split('/')));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return {input: candidate, latest};
  }
  throw new Error('latest.json 指向的 zip/导出目录都不存在：' + candidates.join('；'));
}

function resolveInput(args) {
  if (args.help) return null;
  if (args.entry && args.positional.length) throw new Error('--entry 与位置参数 <zipOrDir> 只能选一种\n' + usage());
  if (args.entry) return latestInputForEntry(args.entry);
  if (args.positional.length === 1) return {input: path.resolve(args.positional[0]), latest: null};
  throw new Error('需要一个提交 ZIP/目录，或使用 --entry <name>\n' + usage());
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  const resolved = resolveInput(args);
  const input = path.resolve(resolved.input);
  if (!fs.existsSync(input)) throw new Error('not found: ' + input);
  const scratch = fs.mkdtempSync(path.join(process.env.TEMP || process.cwd(), 'a3ffa-verify-'));
  try {
    const dir = fs.statSync(input).isFile() ? extract(input, scratch) : input;
    const verify = path.join(dir, 'verify-export.mjs');
    if (!fs.existsSync(verify)) throw new Error('submission lacks verify-export.mjs');
    const result = spawnSync(process.execPath, [verify], {cwd: dir, encoding: 'utf8', windowsHide: true});
    process.stdout.write(result.stdout || '');
    if (result.status !== 0) throw new Error((result.stderr || 'export verify failed').trim());
    console.log('PASS host intake: verified ' + path.basename(dir) +
      (args.entry ? '（--entry ' + args.entry + ' 最新导出）' : ''));
    console.log('提示：verify-export 只验证本地提交包与证据链完整性，不会重跑 162 局挑战或 54 局留出；正式成绩以主持端在冻结环境下独立重跑为准。');
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
