import {createBrawl, buildBrawlPlayerState, stepBrawl} from '../../games/tanks/engine/core/brawl.js';
import {performance} from 'node:perf_hooks';
const SIDES=['A','B','C','D'];
const N=20;
const t0=performance.now();
for(let g=0;g<N;g++){
  const s=createBrawl('crossroads', 2);
  for(let tick=0;tick<600;tick++){
    const acts={};
    for(const id of SIDES){ buildBrawlPlayerState(s,id); acts[id]={move:'stay',fire:false}; }
    const r=stepBrawl(s,acts);
    if(r.end) break;
    s.tick++;
  }
}
const dt=performance.now()-t0;
console.log(`engine-only: ${(dt/N).toFixed(2)} ms/game (${N} games, wall ${Math.round(dt)} ms)`);
