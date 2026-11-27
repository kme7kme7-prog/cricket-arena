import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
const template = path.join(base, 'template');
const sha = data => createHash('sha256').update(data).digest('hex');
const utf8 = text => Buffer.from(text, 'utf8');
function* walk(dir, prefix = '') {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name), rel = prefix ? prefix + '/' + name : name;
    const stat = fs.statSync(full);
    if (stat.isDirectory()) yield* walk(full, rel);
    else if (stat.isFile()) yield [rel, full];
  }
}
function removeFilesOnly(dir) {
  if (!fs.existsSync(dir)) return;
  for (const [rel] of [...walk(dir)]) if (!rel.startsWith('entries/')) fs.unlinkSync(path.join(dir, rel));
}
function copyTemplate(dest, variant) {
  fs.mkdirSync(dest, {recursive: true});
  for (const [rel, src] of walk(template)) {
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    let bytes = fs.readFileSync(src);
    if (rel === 'engine/engine/core-runtime.js') {
      bytes = utf8(bytes.toString('utf8')
        .replaceAll('__VARIANT__', variant)
        .replaceAll('__RULES__', 'cricket-arena/duel-' + variant + '-3.0.0'));
    }
    fs.writeFileSync(target, bytes);
  }
}
function engineManifest(dest, rules) {
  const dir = path.join(dest, 'engine');
  const runtimeFiles = [
    'budget.mjs','child.mjs','duel.mjs','match.mjs','shared.mjs',
    'engine/bot-worker.js','engine/browser-worker.js','engine/core-runtime.js','engine/core.js','engine/replay.js','engine/runtime.js',
    'core/internal.cjs','core/mapgen.cjs','core/standard.cjs','core/supply.cjs'
  ];
  const sha256 = {};
  for (const [rel] of [...walk(dir)]) sha256[rel] = sha(fs.readFileSync(path.join(dir, rel)));
  const files = {};
  for (const rel of runtimeFiles) files[rel] = sha256[rel];
  const runtimeSha = sha(JSON.stringify(files));
  const manifest = {
    version: rules,
    upstream: 'frozen duel internal core + FFA Guided v1.4.1 toolchain architecture',
    base_sha256: sha256['core/internal.cjs'],
    runtime_sha256: runtimeSha,
    runtime_files: runtimeFiles,
    core_sha256: sha256['engine/core-runtime.js'],
    sha256,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
function workspaceManifest(dest, variant, engine) {
  const fileList = [];
  for (const [rel, full] of walk(dest)) {
    if (rel.startsWith('entries/') && rel !== 'entries/README.md') continue;
    if (rel === 'workspace-manifest.json') continue;
    fileList.push({path: rel.replaceAll(path.sep, '/'), sha256: sha(fs.readFileSync(full))});
  }
  const roster = JSON.parse(fs.readFileSync(path.join(dest, 'bot-authoring/训练对手清单.json'), 'utf8'));
  const manifest = {
    schema: 'cricket-arena/authoring-workspace/3',
    rules: 'cricket-arena/duel-' + variant + '-3.0.0',
    node: '>=22',
    core_sha256: engine.core_sha256,
    runtime_sha256: engine.runtime_sha256,
    runtime_hashes: engine.sha256,
    opponents: roster.opponents.map(({id, name, api, group, tier, sha256}) => ({id, name, api, group, tier, sha256})),
    files: fileList.sort((a, b) => a.path.localeCompare(b.path)),
  };
  fs.writeFileSync(path.join(dest, 'workspace-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}
function extras(dest, variant) {
  fs.mkdirSync(path.join(dest, 'entries'), {recursive: true});
  if (!fs.existsSync(path.join(dest, 'entries/README.md'))) fs.writeFileSync(path.join(dest, 'entries/README.md'), 'entries/ 是作者唯一可写区域；每个作品一个目录，由 tools/init.mjs 创建。\n');

}
for (const variant of ['standard', 'supply']) {
  const dest = path.join(base, variant, 'workspace');
  removeFilesOnly(dest);
  copyTemplate(dest, variant);
  extras(dest, variant);
  const engine = engineManifest(dest, 'cricket-arena/duel-' + variant + '-3.0.0');
  workspaceManifest(dest, variant, engine);
  console.log('built ' + variant + '/workspace · core ' + engine.core_sha256 + ' · runtime ' + engine.runtime_sha256);
}
console.log('PASS build duel-guided standard+supply');
