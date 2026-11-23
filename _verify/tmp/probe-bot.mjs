import {createBrawl, buildBrawlPlayerState} from '../../games/tanks/engine/core/brawl.js';
import {performance} from 'node:perf_hooks';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const SIDES=['A','B','C','D'];

function loadVm(code){
  const sandbox={Math,JSON,Date,Array,Object,String,Number,Boolean,Map,Set,Uint8Array,Int8Array,Int16Array,Int32Array,Float32Array,Float64Array};
  vm.createContext(sandbox);
  vm.runInContext(code,sandbox);
  return sandbox.decide;
}
function loadFn(code){
  // plain V8 function in this isolate, no vm context
  return new Function(code + '\n;return decide;')();
}

for(const bot of ['tank26','harrier','vector','viper-longcat']){
  const code=fs.readFileSync(`../../games/tanks/bots/${bot}.js`,'utf8');
  // build a fixed late-game-ish state by running 200 ticks with stay actions
  const s=createBrawl('crossroads',2);
  for(let t=0;t<150;t++){ s.tick++; }
  const views=SIDES.map(id=>buildBrawlPlayerState(s,id));

  for(const [label,make] of [['vm',loadVm],['plain',loadFn]]){
    const decide=make(code);
    // warmup
    for(let i=0;i<30;i++) decide(structuredClone(views[0]));
    const N=100;
    const t0=performance.now();
    for(let i=0;i<N;i++) decide(structuredClone(views[0]));
    const dt=(performance.now()-t0)/N;
    console.log(`${bot.padEnd(16)} ${label.padEnd(6)} ${dt.toFixed(3)} ms/decide`);
  }
}
