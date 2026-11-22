import fs from 'node:fs';
import path from 'node:path';
import {readJson} from './common.mjs';

export function batches(dir, stage) {
  const base = path.join(dir, 'evaluations', stage);
  if (!fs.existsSync(base)) return [];
  const ans = [];
  for (const candidate of fs.readdirSync(base).sort()) {
    const folder = path.join(base, candidate);
    if (!/^[a-f0-9]{64}$/.test(candidate) || !fs.statSync(folder).isDirectory()) continue;
    for (const batch of fs.readdirSync(folder).sort()) {
      const file = path.join(folder, batch, 'report.json');
      if (fs.existsSync(file)) ans.push({candidate, batch, file, report: readJson(file)});
    }
  }
  return ans;
}

export function candidates(dir) {
  const folder = path.join(dir, 'candidates');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter(n => /^[a-f0-9]{64}$/.test(n)).sort().map(sha256 => {
    const folderPath = path.join(folder, sha256), snapshot = path.join(folderPath, 'snapshot.json');
    return {sha256, file: path.join(folderPath, 'bot.js'), manifest: fs.existsSync(snapshot) ? readJson(snapshot) : null};
  });
}
