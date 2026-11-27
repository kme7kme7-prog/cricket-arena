import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createZip} from './workspace/tools/lib/zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.join(HERE, 'workspace');
const CORE_SHA256 = 'f3006fa707d5589ab2f94a214b1abfc38be90e348e5281b925c02e8edaec0ec4';
const sha256 = data => createHash('sha256').update(data).digest('hex');

function parseArgs(argv) {
  const args = {version: 'v1.3', out: null, seal: true};
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '--no-seal') {
      args.seal = false;
    } else if (raw === '--version' || raw === '--out') {
      const key = raw.slice(2);
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(raw + ' 需要参数');
      args[key] = argv[++i];
    } else if (raw.startsWith('--version=')) {
      args.version = raw.slice('--version='.length);
    } else if (raw.startsWith('--out=')) {
      args.out = raw.slice('--out='.length);
    } else if (raw === '--help' || raw === '-h') {
      args.help = true;
    } else {
      throw new Error('未知参数：' + raw);
    }
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(args.version)) throw new Error('--version 只能包含字母、数字、点、下划线或连字符');
  if (!args.out) args.out = path.join(HERE, 'ffa-workspace-' + args.version + '.zip');
  else args.out = path.resolve(args.out);
  return args;
}

function runNode(script, args, cwd, label) {
  const result = spawnSync(process.execPath, [script, ...args], {cwd, encoding: 'utf8', windowsHide: true});
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(label + ' 失败：\n' + [result.stdout, result.stderr].filter(Boolean).join('\n').trim());
  }
  return result;
}

function assertSafeManagedPath(rel) {
  if (typeof rel !== 'string' || !rel) throw new Error('manifest 含空路径');
  if (rel.includes('\\') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw new Error('manifest 含非法路径：' + rel);
  const parts = rel.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('manifest 含路径穿越：' + rel);
  if (rel.startsWith('entries/') && rel !== 'entries/README.md') throw new Error('不得打包参赛者目录：' + rel);
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'nul' || part.startsWith('.run-') || part.startsWith('.export-new-') ||
      lower.endsWith('.tmp') || lower.endsWith('.temp') || part.endsWith('~')) {
      throw new Error('不得打包临时或保留文件：' + rel);
    }
  }
}

function readZipEntries(file) {
  const zip = fs.readFileSync(file);
  if (zip.length < 22 || zip.readUInt32LE(zip.length - 22) !== 0x06054b50) throw new Error('ZIP 缺少 end-of-central-directory');
  const count = zip.readUInt16LE(zip.length - 12);
  const centralSize = zip.readUInt32LE(zip.length - 10);
  const centralOffset = zip.readUInt32LE(zip.length - 6);
  if (centralOffset + centralSize !== zip.length - 22) throw new Error('ZIP central directory 布局不合法');
  const entries = [];
  let at = centralOffset;
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('ZIP central header 不合法');
    const method = zip.readUInt16LE(at + 10);
    const compressedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const localOffset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (method !== 8) throw new Error('ZIP 含非 deflate 条目：' + name);
    if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('ZIP local header 不合法：' + name);
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataAt = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = zip.subarray(dataAt, dataAt + compressedSize);
    const data = zlib.inflateRawSync(compressed);
    if (data.length !== size) throw new Error('ZIP 条目长度不符：' + name);
    entries.push({name, data});
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function validatePackage(zipFile, expected) {
  const entries = readZipEntries(zipFile);
  const actualNames = entries.map(entry => entry.name).sort();
  const expectedNames = expected.map(item => item.rel).sort();
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
    throw new Error('ZIP 文件清单不符：expected ' + expectedNames.length + ', actual ' + actualNames.length);
  }
  const byName = new Map(entries.map(entry => [entry.name, entry.data]));
  let payloadBytes = 0;
  for (const item of expected) {
    const data = byName.get(item.rel);
    if (!data || !data.equals(item.data)) throw new Error('ZIP 内容不符：' + item.rel);
    payloadBytes += data.length;
  }
  if (entries.some(entry => entry.name.split('/').length > 1 && entry.name.split('/')[0] === 'workspace')) {
    throw new Error('ZIP 含多余顶层 workspace/ 嵌套目录');
  }
  return {files: entries.length, payloadBytes};
}

function collectFiles() {
  const manifestFile = path.join(WS, 'workspace-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const rels = ['workspace-manifest.json', ...manifest.files.map(item => item.path), 'entries/README.md'];
  const seen = new Set();
  const files = [];
  for (const rel of rels) {
    assertSafeManagedPath(rel);
    if (seen.has(rel)) throw new Error('打包清单重复：' + rel);
    seen.add(rel);
    const source = path.join(WS, ...rel.split('/'));
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error('缺少受管文件：' + rel);
    files.push({rel, source, data: fs.readFileSync(source)});
  }
  return {manifest, files};
}

function copyToStaging(files, staging) {
  for (const item of files) {
    const target = path.join(staging, ...item.rel.split('/'));
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, item.data);
  }
}

function removeStaging(files, staging) {
  const dirs = new Set();
  for (const item of files) {
    const parts = item.rel.split('/');
    const file = path.join(staging, ...parts);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    for (let length = 1; length < parts.length; length++) dirs.add(parts.slice(0, length).join('/'));
  }
  for (const rel of [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
    fs.rmdirSync(path.join(staging, ...rel.split('/')));
  }
  fs.rmdirSync(staging);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node training/authoring-v3/ffa/pack-workspace.mjs [--version v1.3] [--out <zipPath>] [--no-seal]');
    return;
  }

  if (args.seal) {
    const seal = runNode(path.join(HERE, 'seal-workspace.mjs'), [], HERE, 'seal-workspace');
    if (seal.stdout.trim()) console.log(seal.stdout.trim());
  }

  const check = runNode(path.join(WS, 'tools/check-workspace.mjs'), [], WS, 'check-workspace');
  const checkText = check.stdout.trim();
  if (!checkText.includes('PASS workspace integrity')) throw new Error('check-workspace 未输出 PASS workspace integrity');
  const core = sha256(fs.readFileSync(path.join(WS, 'engine/engine/core-runtime.js')));
  if (core !== CORE_SHA256) throw new Error('冻结核心 SHA 不符：' + core);
  console.log(checkText);

  const {files} = collectFiles();
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ffa-workspace-pack-'));
  try {
    copyToStaging(files, staging);
    fs.mkdirSync(path.dirname(args.out), {recursive: true});
    createZip(staging, args.out);
    const zipBytes = fs.statSync(args.out).size;
    const zipSha = sha256(fs.readFileSync(args.out));
    const summary = validatePackage(args.out, files);
    console.log('PASS workspace package');
    console.log('zip: ' + args.out);
    console.log('files ' + summary.files + ' · payload bytes ' + summary.payloadBytes + ' · zip bytes ' + zipBytes);
    console.log('SHA-256 ' + zipSha);
  } finally {
    removeStaging(files, staging);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
