import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {ROOT, freeze, load, read, sha} from './match.mjs';
import {BUDGET} from './budget.mjs';

function main([action = 'list', ...args]) {
  const {values: flags} = parseArgs({args, options: {
    out: {type: 'string'}, size: {type: 'string'}, seed: {type: 'string'}, opponents: {type: 'string'}}});
  const coaches = path.join(ROOT, 'coaches');
  const roster = read(path.join(coaches, 'roster.json'));
  if (action === 'list') {
    for (const item of roster.entries) console.log([item.id, item.name, item.label, item.sha256].join(' · '));
    return;
  }
  assert.equal(action, 'play', '使用 list 或 play');
  assert.ok(flags.out, 'play 需要 --out=新目录');
  const ids = (flags.opponents ?? 'luna,sol,terra').split(',');
  assert.ok(ids.length === 3 && new Set(ids).size === 3 &&
    ids.every(id => roster.entries.some(item => item.id === id)),
    '--opponents 必须从 luna,sol,terra,sol6 选择三个不同 ID');
  const selected = roster.entries.filter(item => ids.includes(item.id));
  const out = path.resolve(flags.out);
  const size = Number(flags.size ?? 18);
  const requested = flags.seed ?? '11';
  const seed = Number(requested);
  assert.ok([14,18,22].includes(size) && /^\d+$/.test(requested) && seed <= 0xffffffff, '无效地图设置');
  const loadSource = (id, name, file, expected) => {
    const bytes = fs.readFileSync(file);
    if (expected) assert.equal(sha(bytes), expected, '陪练源码摘要不符');
    return {id, name, api: 'modern', bytes};
  };
  const sources = [loadSource('current', '当前稿', path.resolve('bot.js')),
    ...selected.map(e => loadSource(e.id, e.name, path.join(coaches, e.id + '.js'), e.sha256))];
  // A public seed stream, separate from terrain RNG and fixed across retries.
  const key = Buffer.from(sha('cricket-arena/ffa-coaches/public-practice-rng/1'), 'hex');
  const plan = path.join(out, 'plan.json');
  let digest;
  if (fs.existsSync(out)) {
    digest = sha(fs.readFileSync(plan));
    const ctx = load(out, digest);
    assert.equal(ctx.p.key_sha256, sha(key));
    assert.deepEqual(ctx.p.authors.map(e => [e.id,e.name,e.api,e.sha256]),
      sources.map(e => [e.id,e.name,e.api,sha(e.bytes)]));
    assert.equal(ctx.p.kind, 'practice');
    assert.equal(ctx.p.cap, BUDGET.maxTurns);
    assert.equal(ctx.p.mode, 'rotate');
    assert.equal(ctx.p.size, size);
    assert.deepEqual(ctx.p.seeds, [seed]);
  } else {
    digest = freeze(out,sources,[seed],size,BUDGET.maxTurns,'rotate',key,'practice');
  }
  console.log(JSON.stringify({plan_sha256:digest,opponents:selected}));
  const env = {...process.env};
  delete env.NODE_OPTIONS;
  const result = spawnSync(process.execPath, [path.join(ROOT,'ffa.mjs'),'host-run',
    '--run=' + out,'--plan-sha256=' + digest], {stdio:'inherit',env,windowsHide:true});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
try { main(process.argv.slice(2)); }
catch(error) { console.error(error.message); process.exitCode = 1; }
