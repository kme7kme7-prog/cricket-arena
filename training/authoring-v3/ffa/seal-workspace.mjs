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
const hash = data => createHash('sha256').update(data).digest('hex');

const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry =>
  entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);

const rosterFile = path.join(WS, 'bot-authoring/训练对手清单.json');
const roster = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));

const files = walk(WS)
  .map(file => path.relative(WS, file).split(path.sep).join('/'))
  .filter(rel => !rel.startsWith('entries/'))
  .filter(rel => rel !== 'workspace-manifest.json')
  .sort()
  .map(rel => ({path: rel, sha256: hash(fs.readFileSync(path.join(WS, rel)))}));

const old = JSON.parse(fs.readFileSync(path.join(WS, 'workspace-manifest.json'), 'utf8'));
const manifest = {
  schema: old.schema,
  rules: old.rules,
  node: old.node,
  core_sha256: hash(fs.readFileSync(path.join(WS, 'engine/engine/core-runtime.js'))),
  runtime_sha256: old.runtime_sha256,
  runtime_hashes: old.runtime_hashes,
  opponents: roster.opponents.map(({id, name, api, group, tier, sha256}) => ({id, name, api, group, tier, sha256})),
  files,
};
if (manifest.core_sha256 !== '1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f') {
  throw new Error('refusing to seal: frozen core changed to ' + manifest.core_sha256);
}
fs.writeFileSync(path.join(WS, 'workspace-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('sealed ' + files.length + ' files, ' + manifest.opponents.length + ' opponents');
