import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace,readCandidate,hash,writeJson,appendJsonl,policy} from './lib/common.mjs';
import {parsePair} from './lib/batch.mjs';
import {runtime} from './lib/host.mjs';
import {candidates} from './lib/store.mjs';

try {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  const c = readCandidate(args.entry);
  const list = candidates(c.dir);
  if (!list.some(r => r.sha256 === c.sha256) && list.length >= policy().limits.maxCandidates) {
    throw new Error('候选上限为 ' + policy().limits.maxCandidates);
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
  if (!fs.existsSync(snapshot)) {
    writeJson(snapshot, {schema: 'cricket-arena/authoring-freeze/1', entry: args.entry, sha256: c.sha256,
      runtime: runtime(),
      policy_sha256: hash(fs.readFileSync(path.join(process.cwd(), 'bot-authoring/authoring-policy.json'))),
      frozen_at: new Date().toISOString()});
    appendJsonl(path.join(c.dir, 'iteration-log.jsonl'), {event: 'freeze', sha256: c.sha256,
      runtime: runtime(), at: new Date().toISOString()});
  }
  console.log(JSON.stringify({candidate: c.sha256, frozen: true}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
