import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
let fails = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : '')); if (!ok) fails++; };

const MODES = [
  {key: 'classic-duel', map: 'm1', focus: 'opponent=duel-rookie,seed=101,map=m1', inactive: 'function decide(){return {move:"stay",fire:false};}\n', illegal: 'process.exit(1);\n'},
  {key: 'classic-brawl', map: 'crossroads', focus: 'tier=rookie,seed=101,map=crossroads', inactive: 'function decide(){return {move:"stay",fire:false};}\n', illegal: 'eval("1");\n'},
  {key: 'maze-ffa', map: 'set-a', focus: 'tier=rookie,seed=101,map=set-a', inactive: 'export function act(){return {move:0,turn:0,fire:false};}\n', illegal: 'import fs from "node:fs"; export function act(){return 0;}\n'},
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tanks-guided-unit-'));
try {
  for (const m of MODES) {
    const srcWs = path.join(base, '..', m.key, 'workspace');
    const ws = path.join(tmp, m.key);
    fs.cpSync(srcWs, ws, {recursive: true});
    const run = (tool, args) => spawnSync(process.execPath, [path.join(ws, 'tools', tool), ...args], {cwd: ws, encoding: 'utf8', timeout: 120000});

    // 1. Workspace integrity
    const cw = run('check-workspace.mjs', []);
    check(m.key + ': check-workspace PASS', cw.status === 0 && (cw.stdout || '').includes('PASS workspace integrity'), 'exit ' + cw.status);

    // 2. All opponents pass static checkSource (10 for duel, 12 for 4P)
    const driver = await import(pathToFileURL(path.join(ws, 'engine/driver.mjs')).href);
    const roster = JSON.parse(fs.readFileSync(path.join(ws, 'bot-authoring/训练对手清单.json'), 'utf8'));
    const oppOk = roster.opponents.filter(op => driver.checkSource(fs.readFileSync(path.join(ws, op.path), 'utf8')).ok).length;
    const expectedOpp = driver.SEATS === 2 ? 10 : 12;
    check(m.key + ': all ' + expectedOpp + ' opponents pass checkSource', oppOk === expectedOpp && roster.opponents.length === expectedOpp, oppOk + '/' + roster.opponents.length);

    if (m.key === 'maze-ffa') {
      const core = await import(pathToFileURL(path.join(ws, 'engine/maze/engine/engine.js')).href);
      const constantsOk = core.RULES_VERSION === 'maze-tanks-1.3.0' && core.RULES.extraWallRemoval === 0.38 &&
        core.RULES.bulletLife === 240 && core.RULES.bulletBounces === 5;
      const probeCode = `export function reset(info) {}
export function act(view, seat) {
  const arr = [];
  const obj = {};
  let ok = Object.getPrototypeOf(view.tanks) === Object.getPrototypeOf(arr)
    && Object.getPrototypeOf(view.maze.v) === Object.getPrototypeOf(arr)
    && Object.getPrototypeOf(view.rules.weapons) === Object.getPrototypeOf(arr)
    && Object.getPrototypeOf(view.maze) === Object.getPrototypeOf(obj)
    && Object.isFrozen(view.maze) && Object.isFrozen(view.rules);
  const cols = view.maze.cols, rows = view.maze.rows;
  const c = view.maze.cellAt(view.me.x, view.me.y);
  const center = view.maze.cellCenter(c);
  ok = ok && Math.abs(center[0] - view.me.x) < 1e-9 && Math.abs(center[1] - view.me.y) < 1e-9;
  ok = ok && view.maze.cellAt(-99999, -99999) === 0;
  ok = ok && view.maze.cellAt(99999, 99999) === cols * rows - 1;
  const col = c % cols, row = (c / cols) | 0;
  const expect = [
    col < cols - 1 && view.maze.v[row * (cols + 1) + col + 1] === 0,
    row < rows - 1 && view.maze.h[(row + 1) * cols + col] === 0,
    col > 0 && view.maze.v[row * (cols + 1) + col] === 0,
    row > 0 && view.maze.h[row * cols + col] === 0,
  ];
  for (let d = 0; d < 4; d++) ok = ok && view.maze.open(col, row, d) === expect[d];
  ok = ok && view.maze.distance(c, c) === 0 && view.maze.distance(-1, c) === -1;
  let neighbor = -1;
  const dc = [1, 0, -1, 0], dr = [0, 1, 0, -1];
  for (let d = 0; d < 4; d++) if (expect[d]) { neighbor = (row + dr[d]) * cols + col + dc[d]; break; }
  ok = ok && neighbor >= 0 && view.maze.distance(c, neighbor) === 1;
  return ok ? 16 : 0;
}
`;
      let bridgeOk = false, detail = '';
      try {
        const terrain = driver.mapSeed(101, m.map);
        const seats = [0, 1, 2, 3].map(i => ({id: 'probe-' + i, name: 'probe-' + i, sha256: 'probe-' + i, code: probeCode}));
        const replay = await driver.playJob({job: {map: {terrain, size: m.map}}, seats, seeds: seats.map((_, i) => (terrain ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0), cap: 1});
        driver.verifyReplay(replay);
        bridgeOk = replay.meta.faults.every(x => x === 0) && replay.actions[0][0] === 'g';
        detail = 'first-action ' + replay.actions[0][0] + ' faults ' + replay.meta.faults.join(',');
      } catch (error) {
        detail = error.message;
      }
      check('maze-ffa: 1.3.0 rules + guest-realm view/maze bridge', constantsOk && bridgeOk, detail + ' constants=' + constantsOk);
    }

    // 3. init + check-bot PASS on starter, FAIL on inactive & illegal
    const initR = run('init.mjs', ['smoke-bot']);
    const cbPass = run('check-bot.mjs', ['--entry', 'smoke-bot', '--json']);
    let cbJson = null;
    try { cbJson = JSON.parse(cbPass.stdout || '{}'); } catch {}
    const timingOk = typeof cbJson?.avg_ms === 'number' && typeof cbJson?.max_ms === 'number';
    check(m.key + ': init & check-bot PASS on starter (+timing)', initR.status === 0 && cbPass.status === 0 && cbJson?.result === 'PASS' && timingOk,
      'exit ' + cbPass.status + ' avg=' + cbJson?.avg_ms + ' max=' + cbJson?.max_ms + ' ' + (cbPass.stderr || cbPass.stdout || '').slice(0, 120));

    const inactiveFile = path.join(tmp, m.key + '-inactive.js');
    const illegalFile = path.join(tmp, m.key + '-illegal.js');
    fs.writeFileSync(inactiveFile, m.inactive);
    fs.writeFileSync(illegalFile, m.illegal);
    const cbInact = run('check-bot.mjs', ['--bot', inactiveFile]);
    const cbIll = run('check-bot.mjs', ['--bot', illegalFile]);
    const lineReported = m.key !== 'maze-ffa' || ((cbIll.stdout || '') + (cbIll.stderr || '')).includes('第 1 行');
    check(m.key + ': check-bot rejects inactive and banned-API bots', cbInact.status !== 0 && cbIll.status !== 0 && lineReported, 'inact=' + cbInact.status + ' ill=' + cbIll.status + ' line=' + lineReported);

    // 4. evaluate unknown flag rejection
    const badFlag = run('evaluate.mjs', ['--entry', 'smoke-bot', '--stage', 'challenge', '--bogus']);
    check(m.key + ': evaluate rejects unknown flags', badFlag.status !== 0 && ((badFlag.stdout || '') + (badFlag.stderr || '')).includes('未知参数'));

    // 5. E2E evaluate (new + cache hit), feedback, inspect-replay, status, compare, forced export + verify-export
    const ev1 = run('evaluate.mjs', ['--entry', 'smoke-bot', '--stage', 'challenge', '--focus', m.focus, '--jobs', '1']);
    const ev2 = run('evaluate.mjs', ['--entry', 'smoke-bot', '--stage', 'challenge', '--focus', m.focus, '--jobs', '1']);
    check(m.key + ': evaluate runs clean and reuses cache', ev1.status === 0 && ev2.status === 0 && (ev1.stdout || '').includes('[new]') && (ev2.stdout || '').includes('[cache]'),
      's1=' + ev1.status + ' s2=' + ev2.status + ' ' + (ev1.stderr || '').slice(0, 140));

    const fb = run('feedback.mjs', ['--entry', 'smoke-bot', '--json', '--write=true']);
    let fbJson = null;
    try { fbJson = JSON.parse(fb.stdout || '{}'); } catch {}
    const expectedGames = driver.SEATS;
    const expectedCmp = expectedGames * (driver.SEATS - 1);
    check(m.key + ': feedback aggregates accurate games/comparisons',
      fb.status === 0 && fbJson?.stages?.challenge?.games === expectedGames && fbJson?.stages?.challenge?.comparisons === expectedCmp,
      JSON.stringify({g: fbJson?.stages?.challenge?.games, c: fbJson?.stages?.challenge?.comparisons}));

    const st = run('status.mjs', ['--entry', 'smoke-bot', '--json']);
    check(m.key + ': status runs cleanly', st.status === 0 && (st.stdout || '').includes('authoring-status'), 'exit ' + st.status);

    // Find a replay and inspect both frame and timeline
    const evalDir = path.join(ws, 'entries/smoke-bot/evaluations/challenge');
    const shaDir = fs.readdirSync(evalDir)[0];
    const batchDir = fs.readdirSync(path.join(evalDir, shaDir))[0];
    const replayDir = path.join(evalDir, shaDir, batchDir, 'replays');
    const replayFile = path.join(replayDir, fs.readdirSync(replayDir)[0]);
    const ir1 = run('inspect-replay.mjs', ['--replay', replayFile, '--turn', '10', '--seat', '0']);
    const ir2 = run('inspect-replay.mjs', ['--replay', replayFile, '--timeline', '--every', '200']);
    const ir3 = run('inspect-replay.mjs', ['--replay', replayFile, '--turn', '10', '--seat', '0', '--show-input', '--json']);
    const ir4 = m.key === 'maze-ffa' ? run('inspect-replay.mjs', ['--replay', replayFile, '--kills', '--seat', '0', '--json']) : {status: 0, stdout: '{}'};
    let ir3Json = null, ir4Json = null;
    try { ir3Json = JSON.parse(ir3.stdout || '{}'); } catch {}
    try { ir4Json = JSON.parse(ir4.stdout || '{}'); } catch {}
    const inputOk = m.key === 'maze-ffa'
      ? (ir3Json?.input?.me?.seat === 0 && Array.isArray(ir3Json?.input?.chargeBeams) && typeof ir3Json?.fingerprint?.killedByWeapon === 'object' && Array.isArray(ir4Json?.kills))
      : (typeof ir3Json?.input?.self?.x === 'number' && typeof ir3Json?.input?.radar === 'object');
    const duelKillsOk = m.key !== 'classic-duel' || (typeof ir3Json?.fingerprint?.kills === 'number' && typeof ir3Json?.fingerprint?.deaths === 'number');
    check(m.key + ': inspect-replay renders frame, timeline, --show-input & --kills',
      ir1.status === 0 && ir2.status === 0 && ir3.status === 0 && ir4.status === 0 && (ir1.stdout || '').includes('指纹') && inputOk && duelKillsOk,
      'r1=' + ir1.status + ' r2=' + ir2.status + ' r3=' + ir3.status + ' r4=' + ir4.status + ' in=' + inputOk + ' dk=' + duelKillsOk);

    // Modify bot behavior -> evaluate -> compare
    const botPath = path.join(ws, 'entries/smoke-bot/bot.js');
    const orig = fs.readFileSync(botPath, 'utf8');
    const changed = orig.includes('state.tick % 4')
      ? orig.replace('state.tick % 4', '(state.tick + 1) % 4')
      : orig.replace('Math.abs(diff) < 160', 'Math.abs(diff) < 220');
    fs.writeFileSync(botPath, changed);
    const evV2 = run('evaluate.mjs', ['--entry', 'smoke-bot', '--stage', 'challenge', '--focus', m.focus, '--jobs', '1']);
    const cmp = run('compare.mjs', ['--entry', 'smoke-bot', '--a', 'prev', '--b', 'current', '--json']);
    let cmpJson = null;
    try { cmpJson = JSON.parse(cmp.stdout || '{}'); } catch {}
    check(m.key + ': compare pairs same-seed/map games', evV2.status === 0 && cmp.status === 0 && cmpJson?.paired?.games === expectedGames,
      'ev=' + evV2.status + ' cmp=' + cmp.status + ' n=' + cmpJson?.paired?.games);

    // Forced export + host intake verify-export (tiny test policy so unit test finishes fast)
    const testPol = JSON.parse(fs.readFileSync(path.join(ws, 'bot-authoring/authoring-policy.json'), 'utf8'));
    testPol.holdout.sizes = [m.map];
    testPol.holdout.tiers = ['rookie'];
    const rookieCount = roster.opponents.filter(o => o.tier === 'rookie').length;
    testPol.holdout.games = driver.SEATS === 2 ? rookieCount * 2 : 4;
    const polFile = path.join(tmp, m.key + '-policy.json');
    fs.writeFileSync(polFile, JSON.stringify(testPol, null, 2) + '\n');
    const exp = spawnSync(process.execPath, [path.join(ws, 'tools/export.mjs'), '--entry', 'smoke-bot', '--force'],
      {cwd: ws, encoding: 'utf8', timeout: 120000, env: {...process.env, F4F_TEST_POLICY: polFile}});
    const vex = run('verify-export.mjs', ['--entry', 'smoke-bot']);
    const latestPath = path.join(ws, 'entries/smoke-bot/submissions/latest.json');
    const latestJson = fs.existsSync(latestPath) ? JSON.parse(fs.readFileSync(latestPath, 'utf8')) : null;
    const latestSummaryOk = !!(latestJson?.holdout_summary?.by_tier?.rookie && latestJson?.challenge_summary?.by_tier?.rookie);
    const replayIndexPath = latestJson ? path.join(ws, 'entries/smoke-bot', latestJson.export_dir, 'replay/index.json') : null;
    const replayIndex = replayIndexPath && fs.existsSync(replayIndexPath) ? JSON.parse(fs.readFileSync(replayIndexPath, 'utf8')) : null;
    const replayNamesUnique = !replayIndex || new Set((replayIndex.replays || []).map(r => r.file)).size === (replayIndex.replays || []).length;
    check(m.key + ': forced export + verify-export PASS + unique replays + holdout_summary',
      exp.status === 0 && vex.status === 0 && (vex.stdout || '').includes('PASS host intake') && latestSummaryOk && replayNamesUnique,
      'exp=' + exp.status + ' vex=' + vex.status + ' sum=' + latestSummaryOk + ' uniq=' + replayNamesUnique + ' ' + (exp.stderr || vex.stderr || '').slice(0, 140));
  }
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}

process.exitCode = fails ? 1 : 0;
