// Throwaway round-robin grading (not shipped). Aggregates each bot's points across
// 4-player tables so opponents can be bucketed into tiers by measured strength.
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
  const bytes = fs.readFileSync(file);
  return {id, name: id, api: api || 'show1', source: path.resolve(file), sha256: hash(bytes)};
});
const seeds = String(args.seeds || '101,102,103,104,105').split(',').map(Number);
const size = Number(args.size || 18);
const turns = Number(args.turns || 1800);
const out = path.resolve(args.out || 'artifacts/grade/round');
fs.rmSync(out, {recursive: true, force: true});
fs.mkdirSync(out, {recursive: true});

// Deterministic partitions: each seed rotates the bot list, groups of 4.
const groups = [];
for (let s = 0; s < seeds.length; s++) {
  const rotated = bots.map((_, i) => bots[(i + s * 4) % bots.length]);
  for (let g = 0; g + 4 <= rotated.length; g += 4) groups.push({seed: seeds[s], members: rotated.slice(g, g + 4)});
}

const totals = new Map(bots.map(b => [b.id, {games: 0, pts: 0, wins: 0, faults: 0}]));
const run = (a, opts = {}) => spawnSync(process.execPath, [path.join(WS, 'engine/ffa.mjs'), ...a],
  {cwd: WS, encoding: 'utf8', windowsHide: true, env: {...process.env, NODE_OPTIONS: ''}, ...opts});

for (const [i, group] of groups.entries()) {
  const dir = path.join(out, 'g' + i);
  fs.mkdirSync(dir, {recursive: true});
  const rosterFile = path.join(dir, 'roster.json');
  fs.writeFileSync(rosterFile, JSON.stringify(group.members.map(r => ({...r, source: path.relative(dir, r.source).split(path.sep).join('/')})), null, 2));
  const key = path.join(dir, 'seed.key');
  fs.writeFileSync(key, randomBytes(32));
  const runDir = path.join(dir, 'run');
  const prep = run(['host-prepare', '--roster=' + rosterFile, '--roster-sha256=' + hash(fs.readFileSync(rosterFile)),
    '--rng-key=' + key, '--seeds=' + group.seed, '--size=' + size, '--turns=' + turns,
    '--permutations=rotate', '--out=' + runDir]);
  if (prep.status !== 0) { console.error('prep', prep.stdout, prep.stderr); continue; }
  const digest = hash(fs.readFileSync(path.join(runDir, 'plan.json')));
  const go = run(['host-run', '--run=' + runDir, '--plan-sha256=' + digest]);
  if (go.status !== 0) console.error('run', go.stderr.slice(-300));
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
}
const rows = [...totals.entries()].map(([id, t]) => ({id, ...t, rate: t.games ? t.pts / (t.games * 3) : null}))
  .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
for (const r of rows) console.log(r.id.padEnd(16), 'games', String(r.games).padStart(3), 'rate', (r.rate * 100).toFixed(1) + '%', 'wins', r.wins, 'faults', r.faults);
