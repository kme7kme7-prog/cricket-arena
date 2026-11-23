import {createBrawl, buildBrawlPlayerState, stepBrawl} from '../../games/tanks/engine/core/brawl.js';
import {performance} from 'node:perf_hooks';
import fs from 'node:fs';
import vm from 'node:vm';
const SIDES=['A','B','C','D'];
const code=fs.readFileSync('../../games/tanks/bots/tank26.js','utf8');
const sandbox={Math,JSON,Date,Array,Object,String,Number,Boolean,Map,Set,Uint8Array,Int8Array,Int16Array,Int32Array,Float32Array,Float64Array};
vm.createContext(sandbox);
vm.runInContext(code,sandbox);
const decide=sandbox.decide;
const s=createBrawl('crossroads',2);
let tView=0,tDecide=0,tStep=0,tsc=0,n=0;
for(let tick=0;tick<600;tick++){
  const views={};
  let t0=performance.now();
  for(const id of SIDES) views[id]=buildBrawlPlayerState(s,id);
  tView+=performance.now()-t0;
  const acts={};
  for(const id of SIDES){
    t0=performance.now();
    const v=structuredClone(views[id]);
    tsc+=performance.now()-t0;
    t0=performance.now();
    acts[id]=decide(v);
    tDecide+=performance.now()-t0;
    n++;
  }
  t0=performance.now();
  const r=stepBrawl(s,acts);
  tStep+=performance.now()-t0;
  if(r.end) break;
  s.tick++;
}
console.log(`ticks ${s.tick} decisions ${n}`);
console.log(`view build     : ${tView.toFixed(0)} ms`);
console.log(`structuredClone: ${tsc.toFixed(0)} ms (${(tsc/n).toFixed(3)} ms each)`);
console.log(`decide in-proc : ${tDecide.toFixed(0)} ms (${(tDecide/n).toFixed(3)} ms each)`);
console.log(`stepBrawl      : ${tStep.toFixed(0)} ms`);
console.log(`sum            : ${(tView+tsc+tDecide+tStep).toFixed(0)} ms`);
