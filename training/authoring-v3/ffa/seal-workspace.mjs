// Maintainer-only: rebuild workspace-manifest.json after an intentional change to
// the shipped workspace. It lives OUTSIDE training/authoring-v3/ffa/workspace/ on
// purpose, so an author inside the workspace cannot re-seal fixed material and
// turn a tampered engine into a passing self-check.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = path.join(HERE, 'workspace');
const RULES = 'cricket-arena/ffa-standard-2.0.0';
const CORE_SHA256 = 'f3006fa707d5589ab2f94a214b1abfc38be90e348e5281b925c02e8edaec0ec4';
const hash = data => createHash('sha256').update(data).digest('hex');

const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry =>
  entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);

const rosterFile = path.join(WS, 'bot-authoring/训练对手清单.json');
const roster = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));
const old = JSON.parse(fs.readFileSync(path.join(WS, 'workspace-manifest.json'), 'utf8'));

const engineRoot = path.join(WS, 'engine');
const engineManifestFile = path.join(engineRoot, 'manifest.json');
const engineManifest = JSON.parse(fs.readFileSync(engineManifestFile, 'utf8'));
for (const name of Object.keys(engineManifest.sha256 || {})) {
  const file = path.join(engineRoot, name);
  if (fs.existsSync(file)) engineManifest.sha256[name] = hash(fs.readFileSync(file));
}
const runtimeHashes = Object.fromEntries(engineManifest.runtime_files.map(name => [
  name,
  hash(fs.readFileSync(path.join(engineRoot, name))),
]));
const runtimeSha256 = hash(JSON.stringify(runtimeHashes));
const coreSha256 = runtimeHashes['engine/core-runtime.js'];
if (coreSha256 !== CORE_SHA256) {
  throw new Error('refusing to seal: frozen core changed to ' + coreSha256);
}
engineManifest.version = RULES;
engineManifest.runtime_sha256 = runtimeSha256;
engineManifest.core_sha256 = coreSha256;
Object.assign(engineManifest.sha256, runtimeHashes);
const engineText = JSON.stringify(engineManifest, null, 2) + '\n';
if (fs.readFileSync(engineManifestFile, 'utf8') !== engineText) fs.writeFileSync(engineManifestFile, engineText);

const files = walk(WS)
  .map(file => path.relative(WS, file).split(path.sep).join('/'))
  .filter(rel => !rel.startsWith('entries/'))
  .filter(rel => rel !== 'workspace-manifest.json')
  .sort()
  .map(rel => ({path: rel, sha256: hash(fs.readFileSync(path.join(WS, rel)))}));

const manifest = {
  schema: old.schema,
  rules: RULES,
  node: old.node,
  core_sha256: coreSha256,
  runtime_sha256: runtimeSha256,
  runtime_hashes: Object.fromEntries(Object.keys(old.runtime_hashes || {}).map(rel => [
    rel,
    hash(fs.readFileSync(path.join(WS, 'engine', rel))),
  ])),
  opponents: roster.opponents.map(({id, name, api, group, tier, sha256}) => ({id, name, api, group, tier, sha256})),
  files,
};
fs.writeFileSync(path.join(WS, 'workspace-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('sealed ' + files.length + ' files, ' + manifest.opponents.length + ' opponents');
