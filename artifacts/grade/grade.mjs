// Throwaway grading harness (not part of the shipped workspace).
// Usage: node artifacts/grade/grade.mjs --a id:file:api --b ... --c ... --d ... [--seeds 101,102] [--size 18] [--turns 1800] [--out dir]
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';

const WS = path.resolve('training/authoring-v3/ffa/workspace');
const hash = b => createHash('sha256').update(b).digest('hex');
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];

const seats = ['a', 'b', 'c', 'd'].map(k => {
  const [id, file, api] = String(args[k]).split(':');
  const bytes = fs.readFileSync(file);
  return {id, name: id, api: api || 'show1', source: path.resolve(file), sha256: hash(bytes)};
});
const out = path.resolve(args.out || 'artifacts/grade/run');
fs.rmSync(out, {recursive: true, force: true});
fs.mkdirSync(out, {recursive: true});
const rosterFile = path.join(out, 'roster.json');
fs.writeFileSync(rosterFile, JSON.stringify(seats.map(r => ({...r, source: path.relative(out, r.source).split(path.sep).join('/')})), null, 2));
const key = path.join(out, 'seed.key');
fs.writeFileSync(key, randomBytes(32));
const runDir = path.join(out, 'run');
const run = a => {
  const r = spawnSync(process.execPath, [path.join(WS, 'engine/ffa.mjs'), ...a], {cwd: WS, encoding: 'utf8', windowsHide: true, env: {...process.env, NODE_OPTIONS: ''}});
  if (r.status !== 0) { console.error(r.stdout.slice(-2000), r.stderr.slice(-2000)); process.exit(1); }
  return r.stdout.trim();
};
run(['host-prepare', '--roster=' + rosterFile, '--roster-sha256=' + hash(fs.readFileSync(rosterFile)),
  '--rng-key=' + key, '--seeds=' + (args.seeds || '101'), '--size=' + (args.size || 18),
  '--turns=' + (args.turns || 1800), '--permutations=rotate', '--out=' + runDir]);
const digest = hash(fs.readFileSync(path.join(runDir, 'plan.json')));
run(['host-run', '--run=' + runDir, '--plan-sha256=' + digest]);

const plan = JSON.parse(fs.readFileSync(path.join(runDir, 'plan.json'), 'utf8'));
const table = new Map();
for (const job of plan.jobs) {
  const file = path.join(runDir, job.id, 'verified.json');
  if (!fs.existsSync(file)) { console.log('FAULT', job.id); continue; }
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  const target = seats[0].id;
  const seat = job.seats.indexOf(target);
  if (seat < 0) continue;
  const win = v.winner === seat;
  const pts = v.ranks.reduce((s, other, i) => i === seat ? s : s + (v.ranks[seat] < other ? 1 : v.ranks[seat] === other ? 0.5 : 0), 0);
  for (const id of job.seats) {
    if (id === target) continue;
    const it = table.get(id) || {games: 0, pts: 0, wins: 0};
    it.games++; it.pts += pts; it.wins += win ? 1 : 0;
    table.set(id, it);
  }
  console.log(job.id, 'seat', seat, 'ranks', JSON.stringify(v.ranks), 'winner', v.winner, 'turns', v.turns, v.reason);
}
for (const [id, it] of table) console.log(id, 'games', it.games / 3, 'points/game', (it.pts / it.games).toFixed(2), 'wins', it.wins);
