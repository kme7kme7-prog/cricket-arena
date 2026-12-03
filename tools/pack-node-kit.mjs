#!/usr/bin/env node
// 一键同步冻结引擎并写出零依赖 Cricket Node 便携 ZIP。
// 只使用 Node 内置模块：复制引擎、计算 SHA-256、手写 ZIP 容器。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const NODE_KIT = path.join(ROOT, 'node-kit');
const ENGINES_DIR = path.join(NODE_KIT, 'engines');
const ARTIFACTS = path.join(ROOT, 'artifacts');

const DEFAULT_COORDINATOR = 'http://26.146.121.209:8100';

export const MACHINE_PRESETS = Object.freeze({
  'i7-12700h': Object.freeze({
    name: 'i7-12700h-laptop', preset: 'i7-12700h', priority: 'low', resourceMode: 'auto',
    maxConcurrency: 14, minConcurrency: 1, yieldConcurrency: 0, foreignHighPct: 25,
  }),
  'i7-12500h': Object.freeze({
    name: 'i7-12500h-laptop', preset: 'i7-12500h', priority: 'low', resourceMode: 'auto',
    maxConcurrency: 10, minConcurrency: 1, yieldConcurrency: 0, foreignHighPct: 25,
  }),
  'i5-9400': Object.freeze({
    name: 'i5-9400-laptop', preset: 'i5-9400', priority: 'below_normal', resourceMode: 'auto',
    maxConcurrency: 5, minConcurrency: 1, yieldConcurrency: 1, foreignHighPct: 28,
  }),
  'i3-9100t': Object.freeze({
    name: 'i3-9100t-mini', preset: 'i3-9100t', priority: 'below_normal', resourceMode: 'auto',
    maxConcurrency: 3, minConcurrency: 1, yieldConcurrency: 1, foreignHighPct: 30,
  }),
});

function parseArgs(argv) {
  const out = {
    coordinator: DEFAULT_COORDINATOR,
    secret: '',
    preset: 'auto',
    out: path.join(ARTIFACTS, 'CricketNode_Portable.zip'),
    fleet: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fleet') out.fleet = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--coordinator') out.coordinator = argv[++i] || out.coordinator;
    else if (a.startsWith('--coordinator=')) out.coordinator = a.slice('--coordinator='.length);
    else if (a === '--secret') out.secret = argv[++i] || '';
    else if (a.startsWith('--secret=')) out.secret = a.slice('--secret='.length);
    else if (a === '--preset') out.preset = argv[++i] || out.preset;
    else if (a.startsWith('--preset=')) out.preset = a.slice('--preset='.length);
    else if (a === '--out') out.out = path.resolve(argv[++i] || out.out);
    else if (a.startsWith('--out=')) out.out = path.resolve(a.slice('--out='.length));
    else throw new Error('未知参数：' + a);
  }
  return out;
}

function help() {
  console.log(`Cricket Node 便携打包器

用法：
  node tools/pack-node-kit.mjs [选项]

选项：
  --coordinator <url>   中心地址（默认 ${DEFAULT_COORDINATOR}）
  --secret <secret>     预烤节点口令（可选）
  --preset <name>       auto / i7-12700h / i7-12500h / i5-9400 / i3-9100t / linux-server
  --out <zipPath>       通用包输出位置（默认 artifacts/CricketNode_Portable.zip）
  --fleet               同时输出通用包与 Radmin 实机/兼容机专用包

示例：
  node tools/pack-node-kit.mjs --fleet
  node tools/pack-node-kit.mjs --preset linux-server --secret xxx --out artifacts/node.zip`);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const ensureDir = (dir) => fs.mkdirSync(dir, {recursive: true});

function copyFileAtomic(src, dest) {
  ensureDir(path.dirname(dest));
  const data = fs.readFileSync(src);
  const tmp = dest + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, dest);
  return data.length;
}

function writeTextAtomic(dest, text) {
  ensureDir(path.dirname(dest));
  const tmp = dest + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, dest);
}

function copyTree(src, dest, {filter = () => true} = {}) {
  const copied = [];
  if (!fs.existsSync(src)) throw new Error('缺少引擎源目录：' + src);
  const walk = (from, to) => {
    for (const ent of fs.readdirSync(from, {withFileTypes: true})) {
      const s = path.join(from, ent.name);
      const d = path.join(to, ent.name);
      const rel = path.relative(src, s).replace(/\\/g, '/');
      if (!filter(rel, ent)) continue;
      if (ent.isDirectory()) walk(s, d);
      else if (ent.isFile()) {
        const bytes = copyFileAtomic(s, d);
        copied.push({path: path.relative(dest, d).replace(/\\/g, '/'), bytes});
      }
    }
  };
  walk(src, dest);
  return copied;
}

function pruneEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    if (ent.isDirectory()) pruneEmptyDirs(path.join(dir, ent.name));
  }
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {}
}

function removeUnmanagedFiles(dir, keepRelativePaths) {
  if (!fs.existsSync(dir)) return;
  const keep = new Set(keepRelativePaths.map((p) => p.replace(/\\/g, '/')));
  const walk = (cur) => {
    for (const ent of fs.readdirSync(cur, {withFileTypes: true})) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        if (!keep.has(rel)) fs.rmSync(full, {force: true});
      }
    }
  };
  walk(dir);
  pruneEmptyDirs(dir);
}

function copySpecific(entries) {
  const copied = [];
  for (const ent of entries) {
    if (!fs.existsSync(ent.from)) throw new Error('缺少引擎源文件：' + ent.from);
    const bytes = copyFileAtomic(ent.from, ent.to);
    copied.push({path: path.relative(ENGINES_DIR, ent.to).replace(/\\/g, '/'), bytes});
  }
  return copied;
}

export function syncEngines() {
  ensureDir(ENGINES_DIR);
  const copied = [];

  copied.push(...copySpecific([
    {from: path.join(ROOT, 'starter-standard', 'training', 'core', 'internal.js'), to: path.join(ENGINES_DIR, 'duel', 'internal.js')},
    {from: path.join(ROOT, 'starter-standard', 'training', 'core', 'standard.js'), to: path.join(ENGINES_DIR, 'duel', 'standard.js')},
    {from: path.join(ROOT, 'starter', 'training', 'core', 'supply.js'), to: path.join(ENGINES_DIR, 'duel', 'supply.js')},
    {from: path.join(ROOT, 'starter-standard', 'training', 'core', 'LICENSE-JAX.txt'), to: path.join(ENGINES_DIR, 'duel', 'LICENSE-JAX.txt')},
    {from: path.join(ROOT, 'starter-standard', 'training', 'maps.json'), to: path.join(ENGINES_DIR, 'duel', 'maps.json')},
  ]));
  writeTextAtomic(path.join(ENGINES_DIR, 'duel', 'package.json'), JSON.stringify({type: 'commonjs', private: true}, null, 2) + '\n');

  copied.push(...copyTree(path.join(ROOT, 'starter-ffa', 'engine'), path.join(ENGINES_DIR, 'ffa', 'engine'), {
    filter: (rel) => !['bot-worker.js', 'browser-worker.js', 'runtime.js'].includes(rel),
  }));
  copied.push(...copySpecific([
    {from: path.join(ROOT, 'starter-ffa', 'shared.mjs'), to: path.join(ENGINES_DIR, 'ffa', 'shared.mjs')},
  ]));
  writeTextAtomic(path.join(ENGINES_DIR, 'ffa', 'package.json'), JSON.stringify({type: 'module', private: true}, null, 2) + '\n');

  copied.push(...copyTree(path.join(ROOT, 'games', 'tanks', 'engine'), path.join(ENGINES_DIR, 'tanks', 'engine')));
  copied.push(...copySpecific([
    {from: path.join(ROOT, 'games', 'tanks', 'adapter.cjs'), to: path.join(ENGINES_DIR, 'tanks', 'adapter.cjs')},
    {from: path.join(ROOT, 'games', 'tanks', 'provenance.json'), to: path.join(ENGINES_DIR, 'tanks', 'provenance.json')},
  ]));
  writeTextAtomic(path.join(ENGINES_DIR, 'tanks', 'package.json'), JSON.stringify({type: 'module', private: true}, null, 2) + '\n');

  copied.push(...copyTree(path.join(ROOT, 'games', 'maze-tanks', 'engine'), path.join(ENGINES_DIR, 'maze', 'engine')));
  copied.push(...copySpecific([
    {from: path.join(ROOT, 'games', 'maze-tanks', 'runner', 'runner.js'), to: path.join(ENGINES_DIR, 'maze', 'runner', 'runner.js')},
  ]));
  writeTextAtomic(path.join(ENGINES_DIR, 'maze', 'package.json'), JSON.stringify({type: 'module', private: true}, null, 2) + '\n');

  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name !== 'engines-manifest.json') {
        const data = fs.readFileSync(full);
        files.push({
          path: path.relative(ENGINES_DIR, full).replace(/\\/g, '/'),
          bytes: data.length,
          sha256: sha256(data),
        });
      }
    }
  };
  walk(ENGINES_DIR);
  const manifest = {
    format: 'cricket-node-engines-manifest',
    version: 1,
    generatedAt: new Date().toISOString(),
    sources: {
      duel: ['starter-standard/training/core/{internal.js,standard.js,LICENSE-JAX.txt}', 'starter/training/core/supply.js', 'starter-standard/training/maps.json'],
      ffa: ['starter-ffa/engine/', 'starter-ffa/shared.mjs'],
      tanks: ['games/tanks/engine/', 'games/tanks/adapter.cjs'],
      maze: ['games/maze-tanks/engine/', 'games/maze-tanks/runner/runner.js'],
    },
    files,
  };
  writeTextAtomic(path.join(ENGINES_DIR, 'engines-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return {manifest, copiedCount: copied.length};
}

// ------------------------------------------------------------ ZIP writer

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const d = new Date(date);
  const year = Math.max(1980, d.getFullYear());
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return {time, day};
}

function createZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name.replace(/\\/g, '/').replace(/^\/+/, ''), 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const compressed = zlib.deflateRawSync(data, {level: 9});
    const useStore = compressed.length >= data.length;
    const payload = useStore ? data : compressed;
    const method = useStore ? 0 : 8;
    const crc = crc32(data);
    const {time, day} = dosDateTime(entry.mtime ? new Date(entry.mtime) : new Date());

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, payload);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(day, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(payload.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(((entry.mode ?? 0o644) & 0xffff) << 16, 38);
    c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, name]));

    offset += local.length + name.length + payload.length;
  }

  const centralStart = offset;
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, end]);
}

// ------------------------------------------------------------ package build

function isRuntimeExcluded(rel) {
  const p = rel.replace(/\\/g, '/');
  if (p === 'config.json' || p === '.node-state.json' || p === '.node-queue.json') return true;
  if (p === 'verify-local.mjs') return true;
  if (p === 'node.log' || /^node\.log\./.test(p)) return true;
  if (p.startsWith('outbox/') || p.startsWith('logs/')) return true;
  if (p.endsWith('.tmp') || p.includes('.tmp-')) return true;
  return false;
}

function collectNodeKitFiles() {
  const out = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(NODE_KIT, full).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        if (rel === 'outbox' || rel === 'logs') continue;
        walk(full);
      } else if (ent.isFile() && !isRuntimeExcluded(rel)) {
        out.push({full, rel, stat: fs.statSync(full)});
      }
    }
  };
  walk(NODE_KIT);
  return out;
}

function modeForPath(rel) {
  if (/\.(sh|mjs)$/.test(rel)) return 0o755;
  return 0o644;
}

function zipDataFor(file) {
  const data = fs.readFileSync(file.full);
  // Linux 启动脚本和 systemd unit 在 ZIP 内统一 LF；Windows 解压/传输过程不能把 CRLF 带进去。
  if (/\.sh$/.test(file.rel) || /\.service(?:\.example)?$/.test(file.rel)) {
    return Buffer.from(data.toString('utf8').replace(/\r\n?/g, '\n'), 'utf8');
  }
  return data;
}

export function buildPortableZip({outFile, config = null, rootPrefix = ''} = {}) {
  if (!outFile) throw new Error('buildPortableZip 缺 outFile');
  const entries = [];
  for (const file of collectNodeKitFiles()) {
    entries.push({
      name: rootPrefix + file.rel,
      data: zipDataFor(file),
      mtime: file.stat.mtime,
      mode: modeForPath(file.rel),
    });
  }
  if (config) {
    entries.push({
      name: rootPrefix + 'config.json',
      data: JSON.stringify(config, null, 2) + '\n',
      mtime: new Date(),
      mode: 0o644,
    });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const zip = createZip(entries);
  ensureDir(path.dirname(outFile));
  const tmp = outFile + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, zip);
  fs.renameSync(tmp, outFile);
  return {outFile, entries: entries.length, bytes: zip.length, sha256: sha256(zip)};
}

function baseConfig({coordinator, secret, preset}) {
  const machine = MACHINE_PRESETS[preset];
  return {
    coordinator,
    name: machine ? machine.name : (preset === 'linux-server' ? os.hostname() + '-linux' : 'portable-node'),
    secret: secret || '',
    preset: preset || 'auto',
    resourceMode: machine ? machine.resourceMode : 'auto',
    mode: machine ? machine.resourceMode : 'auto',
    priority: machine ? machine.priority : 'below_normal',
    maxConcurrency: machine ? machine.maxConcurrency : undefined,
    minConcurrency: machine ? machine.minConcurrency : undefined,
    yieldConcurrency: machine ? machine.yieldConcurrency : undefined,
    foreignHighPct: machine ? machine.foreignHighPct : undefined,
    tracks: ['duel-standard', 'duel-supply', 'ffa', 'tank-brawl', 'maze-duel', 'maze-ffa'],
    uiPort: 18810,
    yieldProcesses: [],
    quietHours: [],
  };
}

function cleanUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}

export function pack(opts) {
  const sync = syncEngines();
  const outputs = [];
  const universalConfig = cleanUndefined(baseConfig(opts));
  outputs.push(buildPortableZip({outFile: opts.out, config: universalConfig}));

  if (opts.fleet) {
    const fleetDir = path.join(ARTIFACTS, 'fleet');
    for (const [preset, machine] of Object.entries(MACHINE_PRESETS)) {
      const cfg = cleanUndefined({
        ...baseConfig({coordinator: opts.coordinator, secret: opts.secret, preset}),
        ...machine,
      });
      outputs.push(buildPortableZip({
        outFile: path.join(fleetDir, `CricketNode_${preset}.zip`),
        config: cfg,
      }));
    }
  }
  return {sync, outputs};
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    help();
    return;
  }
  if (!/^https?:\/\//i.test(opts.coordinator)) throw new Error('--coordinator 必须是 http(s):// 地址');
  const result = pack(opts);
  console.log(`[pack] engines synced: ${result.sync.manifest.files.length} files, ${result.sync.copiedCount} copied/refreshed`);
  for (const out of result.outputs) {
    console.log(`[pack] ${path.relative(ROOT, out.outFile)} · ${out.entries} entries · ${(out.bytes / 1024).toFixed(1)} KiB · sha256 ${out.sha256.slice(0, 16)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('[pack] failed:', String((error && error.stack) || error));
    process.exitCode = 1;
  }
}
