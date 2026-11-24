// Acceptance harness for the anti-slacking gate. It builds two synthetic authors
// inside a scratch entry and drives the real tools, so the check exercises the
// shipped code path rather than a mock.
//
//   node training/authoring-v3/ffa/dev/accept.mjs --case lazy
//   node training/authoring-v3/ffa/dev/accept.mjs --case diligent
//
// It lives outside the shipped workspace on purpose: the workspace is what an
// entrant receives, and an acceptance harness has no business inside it.
//
// Every number it fabricates is a real game result produced by the real engine:
// the harness only chooses which bot source to run, never what the score is.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {variant} from './variants.mjs';

// The workspace is addressed by path and entered with chdir, so the real tools
// run exactly as an author would run them, while the harness itself stays out of
// the shipped tree.
const WS = fileURLToPath(new URL('../workspace/', import.meta.url));
const wsModule = name => pathToFileURL(path.join(WS, 'tools/lib', name)).href;
const {runStage} = await import(wsModule('batch.mjs'));
const {checkWorkspace, entryDir, policy} = await import(wsModule('common.mjs'));
process.chdir(WS);

const args = process.argv.slice(2);
const pick = name => args.includes('--' + name) ? args[args.indexOf('--' + name) + 1] : null;
const testCase = pick('case');
const entry = pick('entry') || (testCase === 'lazy' ? 'acc-lazy' : testCase === 'improved' ? 'acc-improved' : 'acc-diligent');
const dir = entryDir(entry);
const cfg = policy();

// A deliberately weak bot: expands but never garrisons its general, which is the
// single most common real failure and produces honest losses against every tier.
const WEAK = `'use strict';
function reset() {}
function act(view) {
  const h = view.armies.length, w = view.armies[0].length;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (!view.owned_cells[r][c] || view.armies[r][c] <= 1) continue;
    for (const [dr, dc, d] of [[-1,0,0],[1,0,1],[0,-1,2],[0,1,3]]) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      if (view.mountains[nr][nc] || view.structures_in_fog[nr][nc]) continue;
      if (view.owned_cells[nr][nc]) continue;
      if (view.armies[r][c] - 1 <= view.armies[nr][nc]) continue;
      return [0, r, c, d, 0];
    }
  }
  return [1, 0, 0, 0, 0];
}
module.exports = {act, reset};
`;

// Each version is a genuinely different policy, the way a real author changes
// strategy. They all stay within noise of each other because none of them fixes
// the underlying flaw (never garrisoning the general), which is exactly the
// situation the "cannot improve further" exit is meant to recognise.


// Never delete a directory tree here: this project was once wiped by an
// external recursive delete, so the harness only ever resets the three files it
// owns and leaves recorded evidence in place. Existing reports are reused by
// content hash, which is also what makes a rerun cheap.
function writeEntry() {
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'bot.js'), WEAK);
  fs.writeFileSync(path.join(dir, 'strategy.md'), '# 策略\n\n验收用合成作者。\n');
  const log = path.join(dir, 'iteration-log.jsonl');
  if (!fs.existsSync(log)) fs.writeFileSync(log, '');
}

const STRONG = [
  "'use strict';",
  '// garrison the general, push toward a seen enemy general, else expand.',
  'function reset() {}',
  'function act(view) {',
  '  const h = view.armies.length, w = view.armies[0].length;',
  '  let target = -1;',
  '  for (let r = 0; r < h && target < 0; r++) for (let c = 0; c < w; c++)',
  '    if (view.generals[r][c] && view.opponent_cells[r][c]) { target = r * w + c; break; }',
  '  const steps = [[-1,0,0],[1,0,1],[0,-1,2],[0,1,3]];',
  '  const best = list => list.slice().sort((a, b) => view.armies[b[0]][b[1]] - view.armies[a[0]][a[1]]);',
  '  const cand = [];',
  '  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {',
  '    if (!view.owned_cells[r][c] || view.armies[r][c] <= 1) continue;',
  '    if (view.generals[r][c] && view.armies[r][c] < 30) continue;',
  '    cand.push([r, c]);',
  '  }',
  '  for (const [r, c] of best(cand)) {',
  '    for (const [dr, dc, d] of steps) {',
  '      const nr = r + dr, nc = c + dc;',
  '      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;',
  '      if (view.mountains[nr][nc] || view.structures_in_fog[nr][nc]) continue;',
  '      if (view.owned_cells[nr][nc]) continue;',
  '      if (target >= 0) {',
  '        const tr = (target / w) | 0, tc = target % w;',
  '        const cur = Math.abs(r - tr) + Math.abs(c - tc), nxt = Math.abs(nr - tr) + Math.abs(nc - tc);',
  '        if (nxt > cur) continue;',
  '      }',
  '      if (view.armies[r][c] - 1 <= view.armies[nr][nc]) continue;',
  '      return [0, r, c, d, 0];',
  '    }',
  '  }',
  '  return [1, 0, 0, 0, 0];',
  '}',
  'module.exports = {act, reset};',
  '',
].join('\n');

const tierIds = {
  rookie: ['locust', 'blitz', 'fortress'],
  midline: ['luna6', 'terra56', 'sol6'],
  strong: ['astra', 'sol56', 'sol61'],
};

async function play({tier, seed, size}) {
  return runStage({entry, stage: 'challenge', seed, size, opponents: tierIds[tier]});
}

async function main() {
  checkWorkspace();
  writeEntry();

  if (testCase === 'lazy') {
    // Three games, one seed, one tier: the classic "looks fine, ship it".
    const report = await play({tier: 'rookie', seed: 101, size: 18});
    console.log('跑了 ' + report.games.length + ' 局（1 个种子，1 档陪练）。');
    const sha = freezeAndHash();
    console.log('\n--- submit ---');
    const out = run('tools/submit.mjs', ['--entry', entry, '--candidate', sha]);
    console.log((out.stdout + out.stderr).trim());
    console.log('\n退出码 ' + out.status + '（非 0 = 被拒）');
    if (out.status === 0) throw new Error('FAIL: 偷懒提交没有被拒');
    console.log('PASS: 偷懒提交被拒');
    return;
  }

  if (testCase === 'improved') {
    // Full quota for the weak baseline, then a measured ladder of real policy
    // changes ending in a genuinely stronger bot. This is the honest "improved"
    // path: iteration depth is met by real versions, and the final candidate
    // beats the first by far more than the noise band.
    const boardsAll = [];
    for (const tier of ['rookie', 'midline', 'strong'])
      for (const seed of [101, 202, 303]) for (const size of [14, 18, 22]) boardsAll.push({tier, seed, size});

    for (const board of boardsAll) { await play(board); process.stdout.write('.'); }
    process.stdout.write('\n');
    const weak = freezeAndHash();
    console.log('弱基线 ' + weak.slice(0, 12) + '：108 局打满');

    // Seven intermediate versions, each measured on the fixed iteration boards,
    // so the run has 9 behaviourally distinct sources in total (baseline, seven
    // variants, and the final strong bot) and clears the depth gate.
    // They are real policy variants, so they count as distinct behaviour.
    for (let i = 1; i <= 7; i++) {
      fs.writeFileSync(path.join(dir, 'bot.js'), variant(i));
      for (const tier of ['rookie', 'midline', 'strong']) await play({tier, seed: 101, size: 18});
      freezeAndHash();
      process.stdout.write('中间版' + i + '  ');
    }
    process.stdout.write('\n');

    // The real improvement: the shipped 'strong'-tier opponent, adapted to the
    // authoring ABI. Measured at ~62% in the field, so this is not cosmetic.
    const strongFile = fileURLToPath(new URL('./strong-astra.js', import.meta.url));
    fs.writeFileSync(path.join(dir, 'bot.js'), fs.readFileSync(strongFile));
    for (const board of boardsAll) { await play(board); process.stdout.write('.'); }
    process.stdout.write('\n');
    const strong = freezeAndHash();
    console.log('强化版 ' + strong.slice(0, 12) + '：108 局打满');

    promote(strong);
    console.log(run('tools/status.mjs', ['--entry', entry, '--parent', strong]).stdout.trim());
    const hold = run('tools/holdout.mjs', ['--entry', entry, '--candidate', strong]);
    console.log((hold.stdout + hold.stderr).trim());
    if (hold.status !== 0) throw new Error('FAIL: 留出失败');
    const sub = run('tools/submit.mjs', ['--entry', entry, '--candidate', strong]);
    console.log((sub.stdout + sub.stderr).trim());
    if (sub.status !== 0) throw new Error('FAIL: 有提升的提交被拒');
    console.log('PASS: 有提升的提交被允许（无需 --claim-exhausted）');
    return;
  }

  // Diligent but stuck: run the full quota, then keep trying cosmetic variants.
  const boards = [];
  for (const tier of ['rookie', 'midline', 'strong']) {
    for (const seed of [101, 202, 303]) for (const size of [14, 18, 22]) boards.push({tier, seed, size});
  }
  for (const board of boards) {
    await play(board);
    process.stdout.write('.');
  }
  process.stdout.write('\n');
  const first = freezeAndHash();
  console.log('第一版完成全部 ' + boards.length + ' 批，冻结 ' + first.slice(0, 12));

  // Now the plateau: 9 cosmetic revisions, each fully measured on the fixed
  // iteration boards. Same decisions every time, so no version can beat the
  // first one by more than noise.
  for (let i = 1; i <= 9; i++) {
    fs.writeFileSync(path.join(dir, 'bot.js'), variant(i));
    for (const tier of ['rookie', 'midline', 'strong']) await play({tier, seed: 101, size: 18});
    const sha = freezeAndHash();
    process.stdout.write('版' + i + ' ' + sha.slice(0, 8) + '  ');
  }
  console.log('');

  const last = freezeAndHash();
  // Holdout and submit both insist the live bot.js is the frozen candidate, so
  // promoting the chosen version back is part of finishing honestly.
  promote(first);
  console.log('已把候选 ' + first.slice(0, 12) + ' 推回 bot.js');
  console.log('\n--- status ---');
  console.log(run('tools/status.mjs', ['--entry', entry, '--parent', first]).stdout.trim());

  console.log('\n--- submit without --claim-exhausted ---');
  const plain = run('tools/submit.mjs', ['--entry', entry, '--candidate', first]);
  console.log((plain.stdout + plain.stderr).trim());
  console.log('退出码 ' + plain.status);
  if (plain.status === 0) throw new Error('FAIL: 未声明无法提升却通过了');

  console.log('\n--- holdout ---');
  const holdout = run('tools/holdout.mjs', ['--entry', entry, '--candidate', first]);
  console.log((holdout.stdout + holdout.stderr).trim());
  console.log('退出码 ' + holdout.status);
  if (holdout.status !== 0) throw new Error('FAIL: 留出失败');

  console.log('\n--- submit --claim-exhausted ---');
  const claim = run('tools/submit.mjs', ['--entry', entry, '--candidate', first, '--claim-exhausted']);
  console.log((claim.stdout + claim.stderr).trim());
  console.log('退出码 ' + claim.status);
  if (claim.status !== 0) throw new Error('FAIL: 无提升但努力的提交被拒');
  console.log('PASS: 无提升但努力的提交被允许');
}

function promote(sha) {
  const frozen = path.join(dir, 'candidates', sha, 'bot.js');
  if (!fs.existsSync(frozen)) throw new Error('候选尚未冻结：' + sha);
  fs.copyFileSync(frozen, path.join(dir, 'bot.js'));
}

function freezeAndHash() {
  const out = run('tools/freeze.mjs', ['--entry', entry]);
  if (out.status !== 0) throw new Error('freeze failed: ' + (out.stderr || out.stdout).trim());
  return JSON.parse(out.stdout).candidate;
}

function run(script, params) {
  const env = {...process.env};
  delete env.F4F_TEST_POLICY;
  try {
    const stdout = execFileSync(process.execPath, [path.join(WS, script), ...params],
      {cwd: process.cwd(), encoding: 'utf8', env, windowsHide: true, stdio: 'pipe'});
    return {stdout, stderr: '', status: 0};
  } catch (error) {
    return {stdout: error.stdout?.toString() || '', stderr: error.stderr?.toString() || '', status: error.status ?? 1};
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
