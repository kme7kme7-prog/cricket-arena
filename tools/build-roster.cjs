'use strict';
// Build web/classic/roster.json and web/classic/bots/*.js.
//
// The contract is read straight out of web/classic/web/app.js:
//   roster.json is an ARRAY of { id, name, sha256 }
//   id      must match /^[a-z][a-z0-9-]{1,39}$/
//   sha256  must equal the SHA-256 of /generals/bots/<id>.js, because the page
//           re-hashes the fetched bytes and refuses a mismatch.
//
// The bots themselves are copied from real frozen artefacts that survived the
// wipe, never re-typed: the Show1 legacy roster and the modern opponents that
// the author workspace already pins by hash.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const outBots = path.join(root, 'web', 'classic', 'bots');
const outRoster = path.join(root, 'web', 'classic', 'roster.json');
fs.mkdirSync(outBots, { recursive: true });

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// id -> [source path, display name]
const sources = [
  // Show1 legacy roster (show1 API) — these are the classic exhibition bots
  ['locust', 'training/authoring-v3/duel/engine/legacy/bots/locust.js', '蝗虫'],
  ['blitz', 'training/authoring-v3/duel/engine/legacy/bots/blitz.js', '闪电战'],
  ['fortress', 'training/authoring-v3/duel/engine/legacy/bots/fortress.js', '铁壁'],
  ['random', 'training/authoring-v3/duel/engine/legacy/bots/random.js', '随机走子'],
  ['luna-sentinel', 'training/authoring-v3/duel/engine/legacy/bots/luna-sentinel.js', '月澄 · 哨戒'],
  ['sol-vanguard', 'training/authoring-v3/duel/engine/legacy/bots/sol-vanguard.js', 'Sol · 先锋'],
  ['terra-bastion', 'training/authoring-v3/duel/engine/legacy/bots/terra-bastion.js', 'Terra · 堡垒'],
  // frozen tournament entries
  ['trial-astra-high', 'training/authoring-v3/duel/engine/legacy/bots/trial-astra-high.js', 'Astra · 高阶'],
  ['trial-luna6-max', 'training/authoring-v3/duel/engine/legacy/bots/trial-luna6-max.js', 'Luna6 · 满配'],
  ['trial-sol56-high', 'training/authoring-v3/duel/engine/legacy/bots/trial-sol56-high.js', 'Sol5.6 · 高阶'],
  ['trial-sol61-high', 'training/authoring-v3/duel/engine/legacy/bots/trial-sol61-high.js', 'Sol6.1 · 高阶'],
  ['trial-terra56-high', 'training/authoring-v3/duel/engine/legacy/bots/trial-terra56-high.js', 'Terra5.6 · 高阶'],
];

const roster = [];
for (const [id, rel, name] of sources) {
  const src = path.join(root, rel);
  if (!fs.existsSync(src)) {
    console.log('  SKIP (missing) ' + id + ' <- ' + rel);
    continue;
  }
  const bytes = fs.readFileSync(src);
  fs.writeFileSync(path.join(outBots, id + '.js'), bytes);
  const digest = sha(bytes);
  roster.push({ id, name, sha256: digest });
  console.log('  ' + id.padEnd(20) + String(bytes.length).padStart(6) + ' B  ' + digest.slice(0, 16) + '  ' + name);
}

fs.writeFileSync(outRoster, JSON.stringify(roster, null, 2) + '\n', 'utf8');
console.log('\nroster.json: ' + roster.length + ' entries, ' + fs.statSync(outRoster).size + ' bytes');

// Self-check exactly the way app.js does it.
let bad = 0;
for (const entry of roster) {
  const p = path.join(outBots, entry.id + '.js');
  const got = sha(fs.readFileSync(p));
  if (got !== entry.sha256) {
    console.log('  MISMATCH ' + entry.id);
    bad++;
  }
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(entry.id)) {
    console.log('  BAD ID ' + entry.id);
    bad++;
  }
}
console.log(bad ? 'SELF-CHECK FAILED (' + bad + ')' : 'SELF-CHECK OK — every bot re-hashes to its roster entry');
