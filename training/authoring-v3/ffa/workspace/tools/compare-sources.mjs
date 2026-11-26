import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace,entryDir,hash} from './lib/common.mjs';
import {batches} from './lib/store.mjs';

// Diagnostic only: shows which frozen sources produced identical action streams.
// It never rewrites reports and never changes the ledger.
const args = process.argv.slice(2);
const entry = args.find(a => a.startsWith('--entry='))?.slice(8)
  ?? (args.includes('--entry') ? args[args.indexOf('--entry') + 1] : null);
if (!entry) { console.error('用法: node tools/compare-sources.mjs --entry <作品>'); process.exit(1); }

try {
  checkWorkspace();
  const dir = entryDir(entry);
  const rows = new Map();
  for (const stage of ['practice', 'challenge']) {
    for (const batch of batches(dir, stage)) {
      const sha = batch.report.source_sha256;
      const item = rows.get(sha) ?? {sha, reports: 0, games: 0, fingerprints: []};
      rows.set(sha, item);
      item.reports++;
      item.games += batch.report.games.length;
      const fingerprint = hash(batch.report.games.map(g => g.id + ':' + g.actions_sha256).sort().join('|'));
      item.fingerprints.push(fingerprint);
    }
  }
  const list = [...rows.values()];
  const identical = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (list[i].fingerprints.length && list[i].fingerprints.join(',') === list[j].fingerprints.join(',')) {
      identical.push([list[i].sha.slice(0, 12), list[j].sha.slice(0, 12)]);
    }
  }
  console.log(JSON.stringify({entry, sources: list.map(({sha, reports, games}) => ({source_sha256: sha, reports, games})),
    identical_on_the_same_batches: identical,
    note: '相同动作指纹说明这些版本在同一批公开图上做了同样的决策，不应计为独立策略改进。'}, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
