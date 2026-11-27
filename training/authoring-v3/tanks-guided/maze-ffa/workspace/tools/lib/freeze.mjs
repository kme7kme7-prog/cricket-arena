import fs from 'node:fs';
import path from 'node:path';
import {readCandidate,hash,writeJson,appendJsonl,policy,root} from './common.mjs';
import {runtime} from './host.mjs';
import {candidates} from './store.mjs';

// Shared freeze semantics used by both the advanced freeze command and export.
// A freeze is content-addressed: candidates/<sha256>/bot.js is immutable, and
// snapshot.json records the runtime/policy context once. Re-freezing the same
// bytes is intentionally idempotent and does not rewrite history.
export function freezeCurrent(entryName) {
  const c = readCandidate(entryName);
  const cfg = policy();
  const list = candidates(c.dir);
  if (!list.some(r => r.sha256 === c.sha256) && list.length >= cfg.limits.maxCandidates) {
    throw new Error('候选上限为 ' + cfg.limits.maxCandidates);
  }
  const folder = path.join(c.dir, 'candidates', c.sha256);
  fs.mkdirSync(folder, {recursive: true});
  const source = path.join(folder, 'bot.js');
  if (fs.existsSync(source)) {
    if (hash(fs.readFileSync(source)) !== c.sha256) throw new Error('同 SHA 目录中的源码不一致');
  } else {
    fs.writeFileSync(source, c.bytes, {flag: 'wx'});
  }
  const snapshot = path.join(folder, 'snapshot.json');
  let created = false;
  if (!fs.existsSync(snapshot)) {
    writeJson(snapshot, {schema: 'cricket-arena/authoring-freeze/1', entry: entryName, sha256: c.sha256,
      runtime: runtime(),
      policy_sha256: hash(fs.readFileSync(path.join(root, 'bot-authoring/authoring-policy.json'))),
      frozen_at: new Date().toISOString()});
    appendJsonl(path.join(c.dir, 'iteration-log.jsonl'), {event: 'freeze', sha256: c.sha256,
      runtime: runtime(), at: new Date().toISOString()});
    created = true;
  }
  return {candidate: c.sha256, frozen: true, created, dir: c.dir};
}

export function frozenCandidate(dir, sha256) {
  const folder = path.join(dir, 'candidates', sha256);
  const source = path.join(folder, 'bot.js');
  const snapshot = path.join(folder, 'snapshot.json');
  if (!fs.existsSync(source) || !fs.existsSync(snapshot)) return null;
  if (hash(fs.readFileSync(source)) !== sha256) throw new Error('冻结源码已改变');
  return {sha256, folder, source, snapshot};
}
