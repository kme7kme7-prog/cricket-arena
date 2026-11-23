// Throwaway balanced round-robin grading (not shipped).
// Cyclic design: N bots, table i = bots[i..i+3] (mod N). Each bot appears in 4
// tables per seed round, so every bot faces a comparable spread of opponents.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';

const WS = path.resolve('training/authoring-v3/ffa/workspace');
const hash = b => createHash('sha256').update(b).digest('hex');
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];

const bots = String(args.bots).split(',').map(spec => {
  const [id, file, api] = spec.split('|');
  return {id, name: id, api: api || 'show1', source: path.resolve(file), sha256: hash(fs.readFileSync(file))};
});
const seeds = String(args.seeds || '101,102').split(',').map(Number);
const size = Number(args.size || 18);
const turns = Number(args.turns || 1800);
const out = path.resolve(args.out || 'artifacts/grade/round');
fs.rmSync(out, {recursive: true, force: true});
fs.mkdirSync(out, {recursive: true});

const N = bots.length;
const tables = [];
for (const seed of seeds) for (let i = 0; i < N; i++) tables.push({seed, members: [0, 1, 2, 3].map(k => bots[(i + k) % N])});

const totals = new Map(bots.map(b => [b.id, {games: 0, pts: 0, wins: 0, faults: 0}]));
const run = a => spawnSync(process.execPath, [path.join(WS, 'engine/ffa.mjs'), ...a],
  {cwd: WS, encoding: 'utf8', windowsHide: true, env: {...process.env, NODE_OPTIONS: ''}});

for (const [i, table] of tables.entries()) {
  const dir = path.join(out, 't' + i);
  fs.mkdirSync(dir, {recursive: true});
  const rosterFile = path.join(dir, 'roster.json');
  fs.writeFileSync(rosterFile, JSON.stringify(table.members.map(r => ({...r, source: path.relative(dir, r.source).split(path.sep).join('/')})), null, 2));
  const key = path.join(dir, 'seed.key');
  fs.writeFileSync(key, randomBytes(32));
  const runDir = path.join(dir, 'run');
  const prep = run(['host-prepare', '--roster=' + rosterFile, '--roster-sha256=' + hash(fs.readFileSync(rosterFile)),
    '--rng-key=' + key, '--seeds=' + table.seed, '--size=' + size, '--turns=' + turns,
    '--permutations=rotate', '--out=' + runDir]);
  if (prep.status !== 0) { console.error('prep fail t' + i, prep.stderr.slice(-200)); continue; }
  const digest = hash(fs.readFileSync(path.join(runDir, 'plan.json')));
  run(['host-run', '--run=' + runDir, '--plan-sha256=' + digest]);
  const plan = JSON.parse(fs.readFileSync(path.join(runDir, 'plan.json'), 'utf8'));
  for (const job of plan.jobs) {
    const file = path.join(runDir, job.id, 'verified.json');
    if (!fs.existsSync(file)) { for (const id of job.seats) totals.get(id).faults++; continue; }
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    job.seats.forEach((id, seat) => {
      const t = totals.get(id);
      t.games++;
      if (v.winner === seat) t.wins++;
      for (let j = 0; j < v.ranks.length; j++) if (j !== seat) t.pts += v.ranks[seat] < v.ranks[j] ? 1 : v.ranks[seat] === v.ranks[j] ? 0.5 : 0;
    });
  }
  process.stderr.write('.');
}
process.stderr.write('\n');
const rows = [...totals.entries()].map(([id, t]) => ({id, ...t, rate: t.games ? t.pts / (t.games * 3) : null}))
  .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
const outLines = rows.map(r => [r.id.padEnd(12), 'games', String(r.games).padStart(3), 'rate', (r.rate * 100).toFixed(1) + '%', 'wins', r.wins, 'faults', r.faults].join(' '));
console.log(outLines.join('\n'));
fs.writeFileSync(path.join(out, 'ranking.txt'), outLines.join('\n') + '\n');
