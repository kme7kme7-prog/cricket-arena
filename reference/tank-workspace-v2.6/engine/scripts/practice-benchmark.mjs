import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {runBrawl,BRAWL_VERSION} from '../src/core/brawl.js';
import {BRAWL_MAPS} from '../src/core/brawl-maps.js';
import {PRACTICE_BOTS} from '../src/bots/brawl-roster.js';
import {createLocalAdapter} from '../src/runner/match-runner.js';
import {validateBrawlReplay} from '../src/runner/brawl-replay.js';
import {checkBotSource} from '../src/sandbox/sandbox-check.js';

const args={};
for(let i=2;i<process.argv.length;i++){
 const key=process.argv[i];
 if(!['--bot','--out','--seeds','--maps','--slots'].includes(key)||!process.argv[i+1])throw new Error('参数：--bot 文件 --out 目录 --seeds 2,7 --maps crossroads,islands,ruins --slots 0,1,2,3');
 args[key.slice(2)]=process.argv[++i];
}
const seeds=(args.seeds||process.env.TANK_BRAWL_SEEDS||'2,7').split(',').map(Number);
const maps=(args.maps||BRAWL_MAPS.map(m=>m.id).join(',')).split(',');
const slots=(args.slots||(args.bot?'0,1,2,3':'0')).split(',').map(Number);
if(!seeds.length||seeds.some(n=>!Number.isInteger(n)||n<0||n>4294967295)||!maps.length||maps.some(id=>!BRAWL_MAPS.some(m=>m.id===id))
 ||!slots.length||slots.some(n=>!Number.isInteger(n)||n<0||n>3))throw new Error('地图、种子或槽位参数不合法');
const path=args.bot?resolve(args.bot):null;
const practice=PRACTICE_BOTS.map(r=>({name:r.name,id:r.id,source:readFileSync(new URL(`../src/bots/brawl-${r.id}.js`,import.meta.url),'utf8')}));
const entrant={name:path?'参赛作品':'新兵样本',id:path||'practice-rookie',source:path?readFileSync(path,'utf8'):practice[0].source};
const hash=src=>createHash('sha256').update(src).digest('hex');
for(const p of [entrant,...practice]){const c=checkBotSource(p.source);if(!c.ok)throw new Error(`${p.name}：${c.error}`);}
const out=resolve(args.out||process.env.TANK_BRAWL_REPORT||'verification/practice-latest');mkdirSync(out,{recursive:true});
const rows=[];
for(const mapId of maps)for(const seed of seeds)for(const slot of slots){
 const players=[...practice];players.splice(slot,0,entrant);
 const r=await runBrawl({mapId,seed,botSources:players.map(p=>p.source),adapterFactory:createLocalAdapter});validateBrawlReplay(r);
 const side=Object.keys(r.meta.seatSlots).find(id=>r.meta.seatSlots[id]===slot),rank=r.ranking.find(p=>p.id===side);
 const errors=r.events.filter(e=>['error','timeout'].includes(e.kind));
 const outcome=errors.length?'invalid':r.winners.includes(side)?r.winners.length===1?'win':'draw':'loss';
 const row={mapId,seed,slot,side,ticks:r.frames.length,outcome,rank:rank.rank,points:rank.points,kills:rank.kills,
  errors:errors.map(e=>({side:e.side,kind:e.kind,text:e.text})),replay:`${mapId}-${seed}-slot${slot}.json`};
 rows.push(row);console.log(JSON.stringify(row));
 r.names=Object.fromEntries(Object.entries(r.meta.seatSlots).map(([id,index])=>[id,players[index].name]));
 writeFileSync(join(out,row.replay),JSON.stringify(r));
}
const summary={matches:rows.length,wins:rows.filter(r=>r.outcome==='win').length,draws:rows.filter(r=>r.outcome==='draw').length,
 losses:rows.filter(r=>r.outcome==='loss').length,invalid:rows.filter(r=>r.outcome==='invalid').length,
 maxSeconds:Math.max(...rows.map(r=>r.ticks))/10};
const report={opponentTier:'basic-practice',engineVersion:BRAWL_VERSION,entrant:{path,sha256:hash(entrant.source)},
 opponents:practice.map(p=>({id:p.id,sha256:hash(p.source)})),summary,matches:rows};
writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(summary));
if(summary.invalid)process.exitCode=1;
