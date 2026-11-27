import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Match} from './engine/runtime.js';
import {VARIANT,ranks} from './shared.mjs';
import {BUDGET} from './budget.mjs';
import {load,seatSeeds,json,write,sha,replayResult} from './match.mjs';

const [dir,digest,id,destination]=process.argv.slice(2);
assert.ok(!process.env.NODE_OPTIONS&&process.execArgv.length===0,'Node 参数不允许覆盖赛制');
const ctx=load(dir,digest);
const job=ctx.p.jobs.find(j=>j.id===id);
assert.ok(job,'任务未登记');
const out=destination||path.join(dir,id);
const match=new Match(job.seats.map(id=>ctx.entries.get(id)),{seed:job.map.terrain,size:job.map.size,maxTurns:ctx.p.cap});
const seeds=seatSeeds(ctx.key,job);
for(const [i,slot] of match.slots.entries()){
  slot.seed=seeds[i];
  const ask=slot.ask.bind(slot);
  slot.ask=async view=>{
    const moved=await ask(view);
    if(slot.faults)throw Error(`席 ${i} 回合 ${view.turn+1} 技术故障：${slot.log.at(-1)}`);
    return moved;
  };
}
try{
  await match.init();
  for(const [i,slot] of match.slots.entries()){
    if(slot.faults) throw Error(`启动故障：席 ${i} ${slot.log.at(-1)}`);
    assert.equal(slot.worker.resourceLimits.maxOldGenerationSizeMb,BUDGET.oldMiB);
    assert.equal(slot.worker.resourceLimits.maxYoungGenerationSizeMb,BUDGET.youngMiB);
  }
  while(!match.game.done)await match.step();
  const replay=match.replay();
  Object.assign(replay.meta,{variantVersion:VARIANT,requestedSeed:job.map.requested,terrainSeed:job.map.terrain,
    rngKeySha256:ctx.p.key_sha256,runtime_sha256:ctx.p.runtime_sha256,initial_sha256:job.initial,ranks:ranks(replay),clean:true});
  const stats=replayResult(replay), bytes=json(replay)+'\n';
  fs.writeFileSync(path.join(out,'replay.json'),bytes,{flag:'wx'});
  write(path.join(out,'verified.json'),{id,seats:job.seats,...stats,replay_sha256:sha(bytes)});
}finally{match.cancel();}
