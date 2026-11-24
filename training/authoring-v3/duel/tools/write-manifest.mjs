import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Regenerate workspace-manifest.json after any deliberate change to the workspace.
// The manifest pins every shipped file by SHA-256 so participants can prove the
// engine, opponents and tools were not edited. entries/ is excluded on purpose:
// that is the only directory a participant may write.
const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const digest = buf => createHash('sha256').update(buf).digest('hex');

const SKIP = new Set(['entries', 'node_modules', '.git', '.practice']);
const paths = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else paths.push(relative(root, p).split('\\').join('/'));
  }
})(root);

const files = paths
  .filter(p => p !== 'workspace-manifest.json' && !p.endsWith('.log'))
  .sort()
  .map(p => ({ path: p, sha256: digest(readFileSync(join(root, p))) }));

const profile = JSON.parse(readFileSync(join(root, 'engine/profile.json'), 'utf8'));
const manifest = {
  protocol: 'cricket-arena/authoring-v3/workspace-manifest/1',
  schema: 'cricket-arena/authoring-workspace/3',
  rules: profile.rules,
  node: '>=22',
  core_sha256: profile.coreSha256,
  files
};
writeFileSync(join(root, 'workspace-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('PASS wrote workspace-manifest.json files=' + files.length + ' core=' + profile.coreSha256.slice(0, 12));

