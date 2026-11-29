import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
const WS = path.join(base, '..', 'standard', 'workspace');
const WS_SUP = path.join(base, '..', 'supply', 'workspace');
let fails = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : '')); if (!ok) fails++; };
const imp = async (rel, ws = WS) => import(pathToFileURL(path.join(ws, rel)).href);
const {noiseBand, plateauScan} = await imp('tools/lib/analysis.mjs');
const standard = (await import(pathToFileURL(path.join(WS, 'engine/core/standard.cjs')).href)).default;
const supply = (await import(pathToFileURL(path.join(WS, 'engine/core/supply.cjs')).href)).default;
const mapgen = (await import(pathToFileURL(path.join(WS, 'engine/core/mapgen.cjs')).href)).default;
const {legacySource, modernSource} = await imp('engine/shared.mjs');
const {batchMetrics} = await imp('tools/lib/batch.mjs');
const {analyzeGames} = await imp('tools/lib/diagnose.mjs');

// 3.1.0 sudden death: reveal/no-income exactly at 1200.
const s1199 = standard.createGame({seed: 1, size: 14, maxTurns: 1800});
s1199.time = 1199;
const before = Array.from(s1199.army);
standard.step(s1199, [null, null]);
const revealEvents = s1199.events.filter(e => e.type === 'sudden-death' && e.phase === 'reveal-no-income');
check('3.1.0 t=1200 reveals, stops income, emits exactly one event',
  s1199.time === 1200 && revealEvents.length === 1 && standard.visMask(s1199, 0).every(Boolean) &&
  Array.from(s1199.army).every((v, i) => v === before[i]), JSON.stringify(revealEvents));

// Controlled attrition fixture: exact 2% floor, one minimum, eliminated cells excluded.
const attr = standard.createGame({seed: 1, size: 14, maxTurns: 1800});
attr.owner.fill(-1); attr.army.fill(0); attr.isCity.fill(0); attr.isGeneral.fill(0);
for (const [cell, army] of [[0,2],[1,50],[2,51],[3,100],[4,101]]) { attr.owner[cell] = 0; attr.army[cell] = army; }
attr.owner[5] = 0; attr.army[5] = 1;
attr.owner[10] = 1; attr.army[10] = 100; attr.eliminated[1] = true;
attr.owner[11] = 0; attr.army[11] = 1; attr.isGeneral[11] = 1;
attr.time = 1399;
standard.step(attr, [null, null]);
check('3.1.0 t=1400 attrition exact values and floor one',
  JSON.stringify([0,1,2,3,4].map(i => attr.army[i])) === JSON.stringify([1,49,50,98,99]) &&
  attr.army[5] === 1 && attr.army[10] === 100 &&
  attr.events.filter(e => e.type === 'sudden-death' && e.phase === 'attrition').length === 1,
  JSON.stringify([0,1,2,3,4,5,10].map(i => attr.army[i])));

// Lexicographic turn-limit adjudication and exact tie.
function terminalFixture(tie) {
  const st = standard.createGame({seed: 1, size: 14, maxTurns: 1800});
  st.owner.fill(-1); st.army.fill(0); st.isCity.fill(0); st.isGeneral.fill(0); st.eliminated = [false, false];
  const put=(seat,cell,army,city=false)=>{st.owner[cell]=seat;st.army[cell]=army;st.isCity[cell]=city?1:0;};
  put(0,20,10,true); put(0,21,0,false); put(1,30,10,true); put(1,31,0,false); if(!tie)st.isCity[31]=1; st.time=1799;
  return st;
}
const decisive = terminalFixture(false); standard.step(decisive,[null,null]);
check('3.1.0 t=1800 lexicographic adjudication', decisive.done && decisive.reason === 'turn-limit' && decisive.winner === 1, 'winner '+decisive.winner);
const tied = terminalFixture(true); tied.time = 1799; standard.step(tied,[null,null]);
check('3.1.0 t=1800 exact tie remains winner -1', tied.done && tied.reason === 'turn-limit' && tied.winner === -1, 'winner '+tied.winner);

// Supply connectivity: cut-off land does not produce while connected land does.
const sp = supply.createGame({seed: 1, size: 14, maxTurns: 100});
sp.owner.fill(-1); sp.army.fill(0); sp.isCity.fill(0); sp.isGeneral.fill(0);
sp.owner[0]=0; sp.army[0]=1; sp.isGeneral[0]=1;
sp.owner[1]=0; sp.army[1]=1; sp.isCity[1]=1;
sp.owner[20]=0; sp.army[20]=1; sp.isCity[20]=1;
sp.time=1;
supply.step(sp,[null,null]);
check('supply connectivity controls production', sp.army[0] === 2 && sp.army[1] === 2 && sp.army[20] === 1,
  JSON.stringify([sp.army[0],sp.army[1],sp.army[20]]));
const spObs = supply.observe(sp,0);
check('supply observation exposes supplied_own_cells', Array.isArray(spObs.supplied_own_cells) && spObs.supplied_own_cells[0][0] === true && spObs.supplied_own_cells[1][6] === false);

// 3.1.0 multi-symmetry map generation: seed sweep, exact terrain symmetry,
// general distance/exits, full connectivity, and 28-40 neutral garrisons.
function normalizedTerrain(v) { return v === 1 ? 2 : v === 2 ? 1 : v; }
function exactSymmetryTypes(grid) {
  const size = grid.length;
  return mapgen.SYMMETRIES.filter(symmetry => {
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
      const [rr, cc] = symmetry.pair(r, c, size);
      if (grid[rr][cc] !== normalizedTerrain(grid[r][c])) return false;
    }
    return true;
  }).map(symmetry => symmetry.id);
}
function mapQAFacts(grid) {
  const size = grid.length, flat = grid.flat(), g0 = flat.indexOf(1), g1 = flat.indexOf(2);
  const r0 = Math.floor(g0 / size), c0 = g0 % size, r1 = Math.floor(g1 / size), c1 = g1 % size;
  const dist = new Int16Array(size * size).fill(-1), queue = [g0];
  dist[g0] = 0;
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head], r = Math.floor(cell / size), c = cell % size;
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= size || nc < 0 || nc >= size || grid[nr][nc] === -2) continue;
      const next = nr * size + nc;
      if (dist[next] < 0) { dist[next] = dist[cell] + 1; queue.push(next); }
    }
  }
  let open = 0, connected = 0;
  for (let i = 0; i < flat.length; i++) if (flat[i] !== -2) { open++; if (dist[i] >= 0) connected++; }
  const exits = cell => {
    const r = Math.floor(cell / size), c = cell % size;
    return [[-1,0],[1,0],[0,-1],[0,1]].filter(([dr,dc]) => r+dr >= 0 && r+dr < size && c+dc >= 0 && c+dc < size && grid[r+dr][c+dc] !== -2).length;
  };
  return {distance: Math.abs(r0-r1)+Math.abs(c0-c1), open, connected, exits0: exits(g0), exits1: exits(g1)};
}
const typesBySize = new Map([[14,new Set()],[18,new Set()],[22,new Set()]]);
const cityCountsBySize = new Map([[14,[]],[18,[]],[22,[]]]);
let mapFailures = 0, mapQaFailures = 0, cityRangeFailures = 0, symmetryAmbiguities = 0;
const mapSweepStarted = Date.now();
for (const size of [14,18,22]) for (let seed = 1; seed <= 120; seed++) {
  try {
    const grid = mapgen.makeGrid(seed, size);
    const types = exactSymmetryTypes(grid);
    if (types.length !== 1) symmetryAmbiguities++;
    for (const type of types) typesBySize.get(size).add(type);
    const qa = mapQAFacts(grid);
    if (qa.distance < Math.max(8, Math.floor(size * 0.7)) || qa.connected !== qa.open || qa.exits0 < 3 || qa.exits1 < 3) mapQaFailures++;
    const cities = grid.flat().filter(v => v > 2);
    cityCountsBySize.get(size).push(cities.length);
    if (cities.some(v => v < 28 || v > 40)) cityRangeFailures++;
    mapgen.mapSeed(seed, size);
  } catch {
    mapFailures++;
  }
}
const avgCities = size => {
  const arr = cityCountsBySize.get(size);
  return +(arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length)).toFixed(2);
};
const mapSweepMs = Date.now() - mapSweepStarted;
check('3.1.0 mapgen 120 seeds x 3 sizes: makeGrid/mapSeed all succeed quickly',
  mapFailures === 0 && mapSweepMs < 5000, 'failures '+mapFailures+' in '+mapSweepMs+'ms');
check('3.1.0 mapgen emits all 4 exact symmetry types at every size',
  [14,18,22].every(size => [0,1,2,3].every(type => typesBySize.get(size).has(type))) && symmetryAmbiguities === 0,
  JSON.stringify(Object.fromEntries([...typesBySize].map(([size,types]) => [size,[...types].sort()]))));
check('3.1.0 mapgen keeps distance/connectivity QA and 28-40 neutral city garrisons',
  mapQaFailures === 0 && cityRangeFailures === 0, 'qa '+mapQaFailures+' city '+cityRangeFailures);
check('3.1.0 mapgen scales neutral city count with map area (14 < 18 < 22)',
  avgCities(14) >= 6 && avgCities(14) <= 9 && avgCities(18) >= 10 && avgCities(18) <= 14 && avgCities(22) >= 16 && avgCities(22) <= 20 && avgCities(14) < avgCities(18) && avgCities(18) < avgCities(22),
  JSON.stringify({s14: avgCities(14), s18: avgCities(18), s22: avgCities(22)}));

// 3.1.0 supply starvation: only disconnected owned cells in supply mode decay.
function starvationFixture(engine) {
  const st = engine.createGame({seed: 1, size: 14, maxTurns: 100});
  st.owner.fill(-1); st.army.fill(0); st.isCity.fill(0); st.isGeneral.fill(0); st.eliminated = [false, false];
  st.owner[0] = 0; st.army[0] = 1; st.isGeneral[0] = 1;
  st.owner[1] = 0; st.army[1] = 4;
  st.owner[20] = 0; st.army[20] = 3;
  st.owner[21] = 0; st.army[21] = 1;
  return st;
}
const starve = starvationFixture(supply); starve.time = 4;
supply.step(starve, [null, null]);
check('3.1.0 supply starvation hits disconnected cells at t%5=0 with floor one',
  starve.time === 5 && starve.army[20] === 2 && starve.army[21] === 1 && starve.army[1] === 4,
  JSON.stringify([starve.army[1], starve.army[20], starve.army[21]]));
const noStarveYet = starvationFixture(supply); noStarveYet.time = 3;
supply.step(noStarveYet, [null, null]);
check('3.1.0 supply starvation does not fire off-cycle',
  noStarveYet.time === 4 && noStarveYet.army[20] === 3 && noStarveYet.army[21] === 1,
  JSON.stringify([noStarveYet.army[20], noStarveYet.army[21]]));
const standardNoStarve = starvationFixture(standard); standardNoStarve.time = 4;
standard.step(standardNoStarve, [null, null]);
check('3.1.0 standard mode never applies supply starvation',
  standardNoStarve.time === 5 && standardNoStarve.army[20] === 3 && standardNoStarve.army[21] === 1,
  JSON.stringify([standardNoStarve.army[20], standardNoStarve.army[21]]));

// v1.1 regression: modernSource forwards supplied_own_cells in supply mode and omits in standard mode.
const stdRuntime = (await import(pathToFileURL(path.join(WS, 'engine/engine/core-runtime.js')).href)).default;
const supRuntime = (await import(pathToFileURL(path.join(WS_SUP, 'engine/engine/core-runtime.js')).href)).default;
const probeCode = modernSource(`
module.exports.act = obs => {
  globalThis.__lastSupplied = obs.supplied_own_cells;
  globalThis.__lastMaxTurns = obs.maxTurns;
  return [1, 0, 0, 0, 0];
};
`);
const supCtx = vm.createContext(Object.create(null));
vm.runInContext(probeCode, supCtx, {timeout: 1000});
const supView = supRuntime.viewFor(sp, 0);
vm.runInContext('act(JSON.parse(__view))', Object.assign(supCtx, {__view: JSON.stringify(supView)}), {timeout: 1000});
check('modernSource forwards accurate 2D supplied_own_cells in supply mode',
  Array.isArray(supCtx.__lastSupplied) && supCtx.__lastSupplied.length === 14 &&
  supCtx.__lastSupplied[0][0] === true && supCtx.__lastSupplied[0][1] === true && supCtx.__lastSupplied[1][6] === false &&
  supCtx.__lastMaxTurns === 100,
  JSON.stringify({g: supCtx.__lastSupplied?.[0]?.[0], adj: supCtx.__lastSupplied?.[0]?.[1], cut: supCtx.__lastSupplied?.[1]?.[6]}));

const stdCtx = vm.createContext(Object.create(null));
vm.runInContext(probeCode, stdCtx, {timeout: 1000});
const stdState = stdRuntime.createGame({n: 2, size: 14, seed: 1, maxTurns: 100});
vm.runInContext('act(JSON.parse(__view))', Object.assign(stdCtx, {__view: JSON.stringify(stdRuntime.viewFor(stdState, 0))}), {timeout: 1000});
check('modernSource leaves supplied_own_cells undefined in standard mode',
  stdCtx.__lastSupplied === undefined && stdCtx.__lastMaxTurns === 100,
  String(stdCtx.__lastSupplied));

// Opponent compatibility: legacy and modern opponents compile and return legal four-field/null actions.
const roster = JSON.parse(fs.readFileSync(path.join(WS,'bot-authoring/训练对手清单.json'),'utf8'));
let oppOk = 0;
for (const op of roster.opponents) {
  try {
    const rawCode = fs.readFileSync(path.join(WS,op.path),'utf8');
    const code = op.api === 'modern' ? modernSource(rawCode) : legacySource(rawCode);
    const ctx = vm.createContext(Object.create(null));
    vm.runInContext(code,ctx,{timeout:1000});
    const raw = vm.runInContext('act(JSON.parse(__view))',Object.assign(ctx,{__view:JSON.stringify({
      h:14,w:14,turn:0,player:0,armies:Array(196).fill(0),owned:Array(196).fill(false),opponent:Array(196).fill(false),neutral:Array(196).fill(false),fog:Array(196).fill(true),mountains:Array(196).fill(false),structures_in_fog:Array(196).fill(false),castles:Array(196).fill(false),generals:Array(196).fill(false),visible:Array(196).fill(false),owners:Array(196).fill(-3),land:1,army:1,enemy_land:1,enemy_army:1,players:2,maxTurns:100,rulesVersion:'aob-generals-ffa-1.0.0',mode:'ffa',apiVersion:'aob-generals-bot/1'})}),{timeout:1000});
    if (raw === null || (Array.isArray(raw) && raw.length === 4 && raw.slice(0,3).every(Number.isInteger))) oppOk++;
  } catch {}
}
check('all 9 curated opponents (legacy + modern) compile and return compatible actions with 0 faults', oppOk === 9, oppOk + '/9');

// Latin-square policy arithmetic: 27 batches x 2 seats = 54 games and all nine cells covered.
const policy = JSON.parse(fs.readFileSync(path.join(WS,'bot-authoring/authoring-policy.json'),'utf8'));
const cells = new Set(), tierCoverage = {};
for (const tier of ['rookie','midline','strong']) {
  const rows = policy.iterationSweep.latinSquare[tier] || [];
  tierCoverage[tier] = [new Set(rows.map(x=>x[0])).size, new Set(rows.map(x=>x[1])).size];
  for (const [seed,size] of rows) cells.add(seed+'|'+size);
}
check('iteration Latin square covers 54 games and every seed-size cell',
  cells.size === 9 && Object.values(tierCoverage).every(x=>x[0]===3&&x[1]===3) &&
  policy.holdout.games === 54 && policy.challenge.minValidGames === 162, JSON.stringify(tierCoverage));

// v1.1 regression: 2P batchMetrics must not count decisive 2-seat games as ties_or_shared.
const metrics2p = batchMetrics([
  {seats: ['current', 'stardrift'], ranks: [1, 2], winner: 0, reason: 'last-standing', alive: [0], requested_seed: 101},
  {seats: ['stardrift', 'current'], ranks: [1, 2], winner: 0, reason: 'last-standing', alive: [0], requested_seed: 101},
  {seats: ['current', 'stardrift'], ranks: [1, 1], winner: -1, reason: 'turn-limit', alive: [0, 1], requested_seed: 202},
]);
check('batchMetrics 2P ties_or_shared counts only actual ties',
  metrics2p.ties_or_shared === 1 && metrics2p.wins === 1 && metrics2p.draws === 1 && metrics2p.losses === 1 && metrics2p.comparisons === 3,
  JSON.stringify({ties: metrics2p.ties_or_shared, w: metrics2p.wins, d: metrics2p.draws, l: metrics2p.losses}));

// v1.2.1 regression: analyzeGames 2P tier rate must divide by comparisons (1/game), not 3/game.
const diag2p = analyzeGames([
  {id: 'g1', seats: ['current', 'stardrift'], seat: 0, rivals: ['stardrift'], ranks: [1, 2], won: true, points: 1, turns: 120, reason: 'last-standing', aliveAtEnd: true, captures: []},
  {id: 'g2', seats: ['stardrift', 'current'], seat: 1, rivals: ['stardrift'], ranks: [1, 2], won: false, points: 0, turns: 150, reason: 'last-standing', aliveAtEnd: false, captures: []},
], policy);
check('analyzeGames 2P tier rate uses 1 comparison/game (0.5 not 0.167)',
  diag2p.tiers.strong?.comparisons === 2 && diag2p.tiers.strong?.rate === 0.5,
  JSON.stringify({cmp: diag2p.tiers.strong?.comparisons, rate: diag2p.tiers.strong?.rate}));

// CLI regressions that must fail before running games.
const evaluateUnknown = spawnSync(process.execPath,[path.join(WS,'tools/evaluate.mjs'),'--entry','unit-test','--stage','challenge','--feedback'],{cwd:WS,encoding:'utf8',timeout:10000});
const evalText=(evaluateUnknown.stdout||'')+(evaluateUnknown.stderr||'');
check('evaluate rejects unknown flags before games',evaluateUnknown.status!==0&&evalText.includes('未知参数 --feedback'),'exit '+evaluateUnknown.status);
const verifyUsages=[[],['--entry']].map(argv=>spawnSync(process.execPath,[path.join(WS,'tools/verify-export.mjs'),...argv],{cwd:WS,encoding:'utf8',timeout:10000}));
check('verify-export usage and --entry regressions',verifyUsages.every(r=>r.status!==0&&((r.stdout||'')+(r.stderr||'')).includes('--entry')),'count '+verifyUsages.length);
const compareRun=spawnSync(process.execPath,[path.join(WS,'tools/compare.mjs'),'--entry','unit-test'],{cwd:WS,encoding:'utf8',timeout:10000});
check('compare regression fails cleanly without measured candidates',compareRun.status!==0&&((compareRun.stdout||'')+(compareRun.stderr||'')).length>0,'exit '+compareRun.status);

// check-bot positive/negative protocol & 0%-effective-move & supply-view regressions.
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'duel-guided-unit-'));
const mover=path.join(tmp,'mover.js'),passer=path.join(tmp,'passer.js'),bad=path.join(tmp,'bad.js'),supProbe=path.join(tmp,'sup-probe.js');
fs.writeFileSync(mover,`
const D=[[-1,0],[1,0],[0,-1],[0,1]];
module.exports.act=v=>{
  const H=v.armies.length,W=v.armies[0].length;
  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    if(!v.owned_cells[r][c]||v.armies[r][c]<=1)continue;
    for(let d=0;d<4;d++){const nr=r+D[d][0],nc=c+D[d][1];if(nr>=0&&nr<H&&nc>=0&&nc<W&&!v.mountains[nr][nc])return[0,r,c,d,0];}
  }
  return[1,0,0,0,0];
};
`);
fs.writeFileSync(passer,'module.exports.act=()=>[1,0,0,0,0];\n');
fs.writeFileSync(bad,'module.exports.act=()=>[0,0,0,-1,0];\n');
fs.writeFileSync(supProbe,`
const D=[[-1,0],[1,0],[0,-1],[0,1]];
module.exports.act=v=>{
  if(!Array.isArray(v.supplied_own_cells)||v.supplied_own_cells.length!==v.armies.length)throw new Error('missing supplied_own_cells');
  const H=v.armies.length,W=v.armies[0].length;
  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    if(!v.owned_cells[r][c]||v.armies[r][c]<=1)continue;
    for(let d=0;d<4;d++){const nr=r+D[d][0],nc=c+D[d][1];if(nr>=0&&nr<H&&nc>=0&&nc<W&&!v.mountains[nr][nc])return[0,r,c,d,0];}
  }
  return[1,0,0,0,0];
};
`);
const runBot=(file,ws=WS)=>spawnSync(process.execPath,[path.join(ws,'tools/check-bot.mjs'),'--bot',file,'--turns','12','--games','1','--size','14'],{cwd:ws,encoding:'utf8',timeout:20000});
const moverRun=runBot(mover),passerRun=runBot(passer),badRun=runBot(bad),supProbeRun=runBot(supProbe,WS_SUP);
check('check-bot accepts moving synchronous bot',moverRun.status===0&&(moverRun.stdout||'').includes('PASS check-bot'),'exit '+moverRun.status);
check('check-bot rejects 0% effective move rate bot',passerRun.status!==0&&(passerRun.stdout||'').includes('FAIL check-bot')&&(passerRun.stdout||'').includes('有效走步率为 0%'),'exit '+passerRun.status);
check('check-bot rejects structured invalid direction',badRun.status!==0&&((badRun.stdout||'')+(badRun.stderr||'')).includes('action[3]'),'exit '+badRun.status);
check('check-bot in supply workspace delivers supplied_own_cells to modern bot',supProbeRun.status===0&&(supProbeRun.stdout||'').includes('PASS check-bot'),'exit '+supProbeRun.status);

// v1.1 regression: end-to-end evaluate (cache hit + losses index), feedback (2P comparisons & ties), and compare (tier mapping + paired_competitive + significance).
const e2eWs = path.join(tmp, 'sup-ws-copy');
fs.cpSync(WS_SUP, e2eWs, {recursive: true});
const runTool = (tool, args) => spawnSync(process.execPath, [path.join(e2eWs, 'tools', tool), ...args], {cwd: e2eWs, encoding: 'utf8', timeout: 60000});
const initRun = runTool('init.mjs', ['ucheck']);
const botA = `
const D=[[-1,0],[1,0],[0,-1],[0,1]];
module.exports.act=v=>{
  if(!Array.isArray(v.supplied_own_cells))throw new Error('no supplied_own_cells in match');
  const H=v.armies.length,W=v.armies[0].length;
  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    if(!v.owned_cells[r][c]||v.armies[r][c]<=1||!v.supplied_own_cells[r][c])continue;
    for(let d=0;d<4;d++){const nr=r+D[d][0],nc=c+D[d][1];if(nr>=0&&nr<H&&nc>=0&&nc<W&&!v.mountains[nr][nc]&&!v.owned_cells[nr][nc])return[0,r,c,d,0];}
  }
  return[1,0,0,0,0];
};
`;
const botB = botA.replace('!v.owned_cells[nr][nc]', '!v.owned_cells[nr][nc]&&v.armies[r][c]>2');
const botPath = path.join(e2eWs, 'entries/ucheck/bot.js');
fs.writeFileSync(botPath, botA);
const evalA1 = runTool('evaluate.mjs', ['--entry', 'ucheck', '--stage', 'challenge', '--focus', 'opponent=stardrift,seed=101,size=14', '--jobs', '1']);
const evalA2 = runTool('evaluate.mjs', ['--entry', 'ucheck', '--stage', 'challenge', '--focus', 'opponent=stardrift,seed=101,size=14', '--jobs', '1']);
const evalAOut = (evalA1.stdout || '') + '\n' + (evalA2.stdout || '');
check('supply E2E evaluate delivers supplied_own_cells, reports cache reuse and losses index',
  initRun.status === 0 && evalA1.status === 0 && evalA2.status === 0 &&
  (evalA1.stdout || '').includes('[new]') && (evalA2.stdout || '').includes('[cache]') &&
  evalAOut.includes('losses ('),
  's1=' + evalA1.status + ' s2=' + evalA2.status);

const fbRun = runTool('feedback.mjs', ['--entry', 'ucheck', '--json', '--write=false']);
let fbJson = null;
try { fbJson = JSON.parse(fbRun.stdout || '{}'); } catch {}
const tierStrong = fbJson?.diagnosis?.analysis?.tiers?.strong;
const stageRate = fbJson?.stages?.challenge?.comparisons ? fbJson.stages.challenge.points / fbJson.stages.challenge.comparisons : null;
check('feedback 2P comparisons equal games, tier rate matches stage rate (not 1/3x), and 0 false ties',
  fbRun.status === 0 && fbJson?.stages?.challenge?.games === 2 &&
  fbJson?.stages?.challenge?.comparisons === 2 &&
  fbJson?.stages?.challenge?.by_map?.['101']?.comparisons === 2 &&
  fbJson?.stages?.challenge?.ties_or_shared === 0 &&
  tierStrong?.comparisons === 2 && tierStrong?.rate === stageRate,
  JSON.stringify({g: fbJson?.stages?.challenge?.games, c: fbJson?.stages?.challenge?.comparisons, tierRate: tierStrong?.rate, stageRate, t: fbJson?.stages?.challenge?.ties_or_shared}));

// v1.2.1 regression: check-bot warns when source accesses legacy 1D v.w/v.h fields.
const legacySmell = path.join(tmp, 'legacy-smell.js');
fs.writeFileSync(legacySmell, `
const D=[[-1,0],[1,0],[0,-1],[0,1]];
module.exports.act=v=>{
  const unused=v.w;
  const H=v.armies.length,W=v.armies[0].length;
  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    if(!v.owned_cells[r][c]||v.armies[r][c]<=1)continue;
    for(let d=0;d<4;d++){const nr=r+D[d][0],nc=c+D[d][1];if(nr>=0&&nr<H&&nc>=0&&nc<W&&!v.mountains[nr][nc])return[0,r,c,d,0];}
  }
  return[1,0,0,0,0];
};
`);
const legacyRun = runBot(legacySmell);
check('check-bot warns on legacy 1D v.w/v.h access',
  legacyRun.status === 0 && (legacyRun.stdout || '').includes('旧协议一维视图'),
  'exit ' + legacyRun.status);

fs.writeFileSync(botPath, botB);
const evalB = runTool('evaluate.mjs', ['--entry', 'ucheck', '--stage', 'challenge', '--focus', 'opponent=stardrift,seed=101,size=14', '--jobs', '1']);
const cmpRun = runTool('compare.mjs', ['--entry', 'ucheck', '--a', 'prev', '--b', 'current', '--json']);
let cmpJson = null;
try { cmpJson = JSON.parse(cmpRun.stdout || '{}'); } catch {}
check('compare 2P maps strong tier, populates paired_competitive, and emits significance field',
  evalB.status === 0 && cmpRun.status === 0 &&
  cmpJson?.paired?.games === 2 &&
  cmpJson?.paired_competitive?.games === 2 &&
  'significant' in (cmpJson?.paired || {}) &&
  (cmpJson?.breakdown?.tier || []).some(t => t.key === 'strong' && t.games === 2),
  JSON.stringify({p: cmpJson?.paired?.games, pc: cmpJson?.paired_competitive?.games, tiers: cmpJson?.breakdown?.tier?.map(t => t.key)}));

fs.rmSync(tmp, {recursive: true, force: true});

// Noise-band arithmetic remains game-level, not comparison-inflated.
const band=noiseBand(0.5,162,0.5,162,1.96);
check('162-game noise band is narrow and game-level',band>0.06&&band<0.12,(band*100).toFixed(1)+' points');
check('plateau scanner exists',typeof plateauScan==='function');

process.exitCode = fails ? 1 : 0;
