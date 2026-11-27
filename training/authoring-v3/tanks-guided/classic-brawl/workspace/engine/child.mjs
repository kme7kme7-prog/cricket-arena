import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as D from './driver.mjs';
import {BUDGET} from './budget.mjs';
import {load,seatSeeds,json,write,sha,replayResult} from './match.mjs';

const [dir,digest,id,destination]=process.argv.slice(2);
assert.ok(!process.env.NODE_OPTIONS&&process.execArgv.length===0,'Node 参数不允许覆盖赛制');
const ctx=load(dir,digest);
const job=ctx.p.jobs.find(j=>j.id===id);
assert.ok(job,'任务未登记');
const out=destination||path.join(dir,id);
const seats=job.seats.map(id=>ctx.entries.get(id));
const seeds=seatSeeds(ctx.key,job);
const replay=await D.playJob({job,seats,seeds,cap:ctx.p.cap,budget:BUDGET});
Object.assign(replay.meta,{variantVersion:D.VARIANT,requestedSeed:job.map.requested,terrainSeed:job.map.terrain,
  size:job.map.size,maxTurns:ctx.p.cap,rngKeySha256:ctx.p.key_sha256,runtime_sha256:ctx.p.runtime_sha256,
  initial_sha256:job.initial,clean:true});
const stats=replayResult(replay), bytes=json(replay)+'\n';
fs.writeFileSync(path.join(out,'replay.json'),bytes,{flag:'wx'});
write(path.join(out,'verified.json'),{id,seats:job.seats,...stats,replay_sha256:sha(bytes)});
