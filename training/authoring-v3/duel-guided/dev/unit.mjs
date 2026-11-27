import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
const WS = path.join(base, '..', 'standard', 'workspace');
let fails = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : '')); if (!ok) fails++; };
const imp = async rel => import(pathToFileURL(path.join(WS, rel)).href);
const {noiseBand, plateauScan} = await imp('tools/lib/analysis.mjs');
const standard = (await import(pathToFileURL(path.join(WS, 'engine/core/standard.cjs')).href)).default;
const supply = (await import(pathToFileURL(path.join(WS, 'engine/core/supply.cjs')).href)).default;
const {legacySource} = await imp('engine/shared.mjs');

// 3.0.0 sudden death: reveal/no-income exactly at 1200.
const s1199 = standard.createGame({seed: 1, size: 14, maxTurns: 1800});
s1199.time = 1199;
const before = Array.from(s1199.army);
standard.step(s1199, [null, null]);
const revealEvents = s1199.events.filter(e => e.type === 'sudden-death' && e.phase === 'reveal-no-income');
check('3.0.0 t=1200 reveals, stops income, emits exactly one event',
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
check('3.0.0 t=1400 attrition exact values and floor one',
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
check('3.0.0 t=1800 lexicographic adjudication', decisive.done && decisive.reason === 'turn-limit' && decisive.winner === 1, 'winner '+decisive.winner);
const tied = terminalFixture(true); tied.time = 1799; standard.step(tied,[null,null]);
check('3.0.0 t=1800 exact tie remains winner -1', tied.done && tied.reason === 'turn-limit' && tied.winner === -1, 'winner '+tied.winner);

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
check('supply observation exposes supplied_own_cells', Array.isArray(spObs.supplied_own_cells) && spObs.supplied_own_cells[0][0] === true);

// Legacy opponent compatibility: wrapper compiles and produces legal four-field/null actions.
const roster = JSON.parse(fs.readFileSync(path.join(WS,'bot-authoring/训练对手清单.json'),'utf8'));
let legacyOk = 0;
for (const op of roster.opponents) {
  try {
    const code = legacySource(fs.readFileSync(path.join(WS,op.path),'utf8'));
    const ctx = vm.createContext(Object.create(null));
    vm.runInContext(code,ctx,{timeout:1000});
    const view = standard.createGame({seed:1,size:14,maxTurns:100});
    const raw = vm.runInContext('act(JSON.parse(__view))',Object.assign(ctx,{__view:JSON.stringify({
      h:14,w:14,turn:0,player:0,armies:Array(196).fill(0),owned:Array(196).fill(false),opponent:Array(196).fill(false),neutral:Array(196).fill(false),fog:Array(196).fill(true),mountains:Array(196).fill(false),structures_in_fog:Array(196).fill(false),castles:Array(196).fill(false),generals:Array(196).fill(false),visible:Array(196).fill(false),owners:Array(196).fill(-3),land:1,army:1,enemy_land:1,enemy_army:1,players:2,maxTurns:100,rulesVersion:'aob-generals-ffa-1.0.0',mode:'ffa',apiVersion:'aob-generals-bot/1'})}),{timeout:1000});
    if (raw === null || (Array.isArray(raw) && raw.length === 4 && raw.slice(0,3).every(Number.isInteger))) legacyOk++;
  } catch {}
}
check('9 legacy opponents compile and return compatible actions with 0 faults', legacyOk === 9, legacyOk + '/9');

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

// CLI regressions that must fail before running games.
const evaluateUnknown = spawnSync(process.execPath,[path.join(WS,'tools/evaluate.mjs'),'--entry','unit-test','--stage','challenge','--feedback'],{cwd:WS,encoding:'utf8',timeout:10000});
const evalText=(evaluateUnknown.stdout||'')+(evaluateUnknown.stderr||'');
check('evaluate rejects unknown flags before games',evaluateUnknown.status!==0&&evalText.includes('未知参数 --feedback'),'exit '+evaluateUnknown.status);
const verifyUsages=[[],['--entry']].map(argv=>spawnSync(process.execPath,[path.join(WS,'tools/verify-export.mjs'),...argv],{cwd:WS,encoding:'utf8',timeout:10000}));
check('verify-export usage and --entry regressions',verifyUsages.every(r=>r.status!==0&&((r.stdout||'')+(r.stderr||'')).includes('--entry')),'count '+verifyUsages.length);
const compareRun=spawnSync(process.execPath,[path.join(WS,'tools/compare.mjs'),'--entry','unit-test'],{cwd:WS,encoding:'utf8',timeout:10000});
check('compare regression fails cleanly without measured candidates',compareRun.status!==0&&((compareRun.stdout||'')+(compareRun.stderr||'')).length>0,'exit '+compareRun.status);

// check-bot positive/negative protocol regression.
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'duel-guided-unit-'));
const good=path.join(tmp,'good.js'),bad=path.join(tmp,'bad.js');
fs.writeFileSync(good,'module.exports.act=()=>[1,0,0,0,0];\n');
fs.writeFileSync(bad,'module.exports.act=()=>[0,0,0,-1,0];\n');
const runBot=file=>spawnSync(process.execPath,[path.join(WS,'tools/check-bot.mjs'),'--bot',file,'--turns','5','--games','1','--size','14'],{cwd:WS,encoding:'utf8',timeout:20000});
const goodRun=runBot(good),badRun=runBot(bad);
check('check-bot accepts legal synchronous bot',goodRun.status===0&&(goodRun.stdout||'').includes('PASS check-bot'),'exit '+goodRun.status);
check('check-bot rejects structured invalid direction',badRun.status!==0&&((badRun.stdout||'')+(badRun.stderr||'')).includes('action[3]'),'exit '+badRun.status);

// Noise-band arithmetic remains game-level, not comparison-inflated.
const band=noiseBand(0.5,162,0.5,162,1.96);
check('162-game noise band is narrow and game-level',band>0.06&&band<0.12,(band*100).toFixed(1)+' points');
check('plateau scanner exists',typeof plateauScan==='function');

process.exitCode = fails ? 1 : 0;
