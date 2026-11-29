import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');

const TARGETS = [
  {variant: 'classic-duel', zipName: 'tank-duel-guided-v1.3.1.zip'},
  {variant: 'classic-brawl', zipName: 'tank-brawl-guided-v1.3.1.zip'},
  {variant: 'maze-ffa', zipName: 'maze-tanks-ffa-guided-v1.3.1.zip'},
];

function runChecker(workspace) {
  const result = spawnSync(process.execPath, [path.join(workspace, 'tools/check-workspace.mjs')], {cwd: workspace, encoding: 'utf8'});
  if (result.status !== 0 || !(result.stdout || '').includes('PASS workspace integrity')) {
    throw new Error('check-workspace failed in ' + workspace + '\n' + result.stdout + result.stderr);
  }
}

function copyManifestFiles(workspace, stage) {
  const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'workspace-manifest.json'), 'utf8'));
  const files = manifest.files.map(item => item.path);
  if (!files.includes('entries/README.md')) files.push('entries/README.md');
  if (!files.includes('workspace-manifest.json')) files.push('workspace-manifest.json');
  const seen = new Set();
  for (const rel of files.sort()) {
    if (!/^[A-Za-z0-9._\/\u4e00-\u9fff-]+$/.test(rel) || rel.includes('..')) throw new Error('unsafe manifest path ' + rel);
    if (seen.has(rel)) throw new Error('duplicate manifest path ' + rel);
    seen.add(rel);
    const src = path.join(workspace, rel), dst = path.join(stage, rel);
    if (!fs.existsSync(src)) throw new Error('manifest file missing ' + rel);
    if (!['entries/README.md', 'workspace-manifest.json'].includes(rel) &&
        sha(fs.readFileSync(src)) !== manifest.files.find(item => item.path === rel)?.sha256) {
      throw new Error('manifest hash mismatch ' + rel);
    }
    fs.mkdirSync(path.dirname(dst), {recursive: true});
    fs.copyFileSync(src, dst);
  }
  return [...seen].sort();
}

async function packOne({variant, zipName}) {
  const workspace = path.join(base, variant, 'workspace');
  runChecker(workspace);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tanks-guided-pack-'));
  try {
    const stage = path.join(tmp, 'workspace');
    fs.mkdirSync(stage, {recursive: true});
    const names = copyManifestFiles(workspace, stage);
    const {createZip} = await import(pathToFileURL(path.join(workspace, 'tools/lib/zip.mjs')).href);
    const dist = path.join(base, 'dist');
    fs.mkdirSync(dist, {recursive: true});
    const zip = path.join(dist, zipName);
    if (fs.existsSync(zip)) fs.unlinkSync(zip);
    createZip(stage, zip);
    const first = fs.readFileSync(zip);
    const zip2 = path.join(dist, zipName + '.repeat');
    if (fs.existsSync(zip2)) fs.unlinkSync(zip2);
    createZip(stage, zip2);
    const second = fs.readFileSync(zip2);
    fs.unlinkSync(zip2);
    if (!first.equals(second)) throw new Error(variant + ' zip is not deterministic');
    return {variant, zip, bytes: first.length, sha256: sha(first), files: names.length};
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

for (const t of TARGETS) {
  const row = await packOne(t);
  console.log(row.variant.padEnd(14) + ' ' + row.zip + ' · ' + row.bytes + ' bytes · sha256 ' + row.sha256 + ' · files ' + row.files);
}
console.log('PASS deterministic tanks-guided packing');
