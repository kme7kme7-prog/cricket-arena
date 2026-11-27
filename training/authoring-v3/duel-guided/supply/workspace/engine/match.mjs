import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import E from './engine/core.js';
import {validateReplay} from './engine/replay.js';
import {BUDGET} from './budget.mjs';
import {VARIANT,mapSeed,ranks,modernSource,legacySource} from './shared.mjs';

export const ROOT=path.dirname(fileURLToPath(import.meta.url));
export const json=JSON.stringify;
export const sha=data=>createHash('sha256').update(data).digest('hex');
export const read=file=>JSON.parse(fs.readFileSync(file));
export const write=(file,value)=>fs.writeFileSync(file,json(value)+'\n',{flag:'wx'});
const ID=/^[a-z][a-z0-9-]{0,39}$/;

export function runtime(){
  const m=read(path.join(ROOT,'manifest.json'));
  assert.equal(m.version,VARIANT);
  const files=Object.fromEntries(m.runtime_files.map(name=>{
    const digest=sha(fs.readFileSync(path.join(ROOT,name)));
    assert.equal(digest,m.sha256[name],'运行时指纹不符 '+name);
    return [name,digest];
  }));
  assert.equal(sha(json(files)),m.runtime_sha256);
  assert.equal(files['engine/core-runtime.js'],m.core_sha256);
  return {runtime_sha256:m.runtime_sha256,core_sha256:m.core_sha256,node:process.version};
}

export function entrant(meta,bytes){
  assert.ok(ID.test(meta.id) && ['modern','show1','legacy'].includes(meta.api),'作品 ID 或 API 不符');
  assert.ok(typeof meta.name==='string' && meta.name.trim() && meta.name.length<=80,'作品名无效');
  assert.ok(bytes.length>=1 && bytes.length<=65536,'bot.js 须为 1–65,536 UTF-8 字节');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const digest=sha(bytes);
  if(meta.sha256!==undefined) assert.equal(digest,meta.sha256,'稿件指纹不符 '+meta.id);
  const {id,name,api}=meta;
  return {id,name,api,sha256:digest,code:api==='modern'?modernSource(text):api==='legacy'?legacySource(text):text};
}

export function arrangements(ids,mode){
  const perm=a=>a.length?a.flatMap((v,i)=>perm(a.filter((_,j)=>i!==j)).map(p=>[v,...p])):[[]];
  return mode==='all'?perm(ids):ids.map((_,i)=>[...ids.slice(i),...ids.slice(0,i)]);
}

const gameFor=(map,cap)=>E.createGame({n:2,size:map.size,seed:map.terrain,maxTurns:cap});
export function schedule(seeds,size,cap,seats,mode){
  return seeds.flatMap(seed=>{
    const map={requested:seed,terrain:mapSeed(seed,size),size};
    const initial=sha(json(E.snapshot(gameFor(map,cap))));
    return arrangements(seats,mode).map((seats,i)=>({id:`s${seed}-r${i}`,map,seats,initial}));
  });
}

export function freeze(dir,sources,seeds,size,cap,mode,key,kind){
  assert.equal(sources.length,2);
  const authors=sources.map(({bytes,...meta})=>{
    const {code,...entry}=entrant(meta,bytes);
    return entry;
  });
  assert.equal(new Set(authors.map(e=>e.id)).size,2,'作品 ID 重复');
  assert.equal(key.length,32,'本机 RNG 密钥须为 32 字节');
  const plan={version:VARIANT,...runtime(),budget:BUDGET,kind,cap,mode,seeds,size,
    rng:'hmac-sha256/requestedSeed/entrantId/mulberry32',key_sha256:sha(key),authors,
    jobs:schedule(seeds,size,cap,authors.map(e=>e.id),mode)};
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(dir,'sources'));
  for(const {id,bytes} of sources)fs.writeFileSync(path.join(dir,'sources',id+'.js'),bytes,{flag:'wx'});
  fs.writeFileSync(path.join(dir,'rng.key'),key,{flag:'wx',mode:0o600});
  write(path.join(dir,'plan.json'),plan);
  return sha(fs.readFileSync(path.join(dir,'plan.json')));
}

export function load(dir,digest){
  const bytes=fs.readFileSync(path.join(dir,'plan.json'));
  assert.equal(sha(bytes),digest,'赛程 SHA-256 与批准值不同');
  const p=JSON.parse(bytes);
  assert.equal(p.version,VARIANT);
  for(const [k,v] of Object.entries(runtime()))assert.equal(p[k],v,'运行身份不同 '+k);
  assert.deepEqual(p.budget,BUDGET);
  assert.ok(['practice','host','preflight'].includes(p.kind)&&['rotate','all'].includes(p.mode));
  assert.ok(Number.isInteger(p.cap)&&p.cap>=1&&p.cap<=BUDGET.maxTurns);
  if(p.kind==='host') assert.ok([600,BUDGET.maxTurns].includes(p.cap)&&['all','rotate'].includes(p.mode),'主持批次预算或排列非法');
  assert.deepEqual(p.jobs,schedule(p.seeds,p.size,p.cap,p.authors.map(e=>e.id),p.mode));
  const key=fs.readFileSync(path.join(dir,'rng.key'));
  assert.ok(key.length===32&&sha(key)===p.key_sha256,'本机密钥指纹不符');
  const entries=new Map(p.authors.map(meta=>[meta.id,entrant(meta,fs.readFileSync(path.join(dir,'sources',meta.id+'.js')))]));
  return {p,entries,key,digest};
}

export function seatSeeds(key,job){
  return job.seats.map(id=>createHmac('sha256',key).update(`${job.map.requested}/${id}`).digest().readUInt32LE());
}

export function replayResult(replay){
  validateReplay(replay);
  const {meta,frames,moves}=replay;
  assert.ok(meta.n===2&&meta.variantVersion===VARIANT&&meta.clean===true&&meta.complete===true&&meta.faults.every(n=>n===0));
  assert.equal(moves.length,meta.turns);
  assert.equal(mapSeed(meta.requestedSeed,meta.h),meta.seed);
  assert.equal(meta.terrainSeed,meta.seed);
  const state=gameFor({size:meta.h,terrain:meta.seed},meta.maxTurns);
  for(let i=0;i<frames.length;i++){
    const frame=E.snapshot(state);
    for(const k of Object.keys(frame))assert.deepEqual(frame[k],frames[i][k],`回合 ${i}: ${k}`);
    if(i<moves.length){
      assert.equal(state.done,false,'终局后仍有动作');
      assert.ok(Array.isArray(moves[i])&&moves[i].length===2&&moves[i].every(a=>!E.actionError(a,state)),'不合法的回放动作');
      E.tick(state,moves[i]);
    }
  }
  assert.ok(state.done&&state.time===meta.turns&&state.winner===meta.winner&&state.reason===meta.reason);
  assert.deepEqual(ranks(replay),meta.ranks);
  return {turns:state.time,winner:state.winner,reason:state.reason,ranks:meta.ranks,alive:state.eliminated.flatMap((out,i)=>out?[]:[i]),
    points:meta.ranks.map((r,i)=>meta.ranks.reduce((s,q,j)=>s+(i===j?0:r<q?1:r===q?0.5:0),0)),faults:meta.faults,
    actions_sha256:sha(json(moves)),terminal_sha256:sha(json(frames.at(-1)))};
}

export function archive(attempt,ctx,job,exit){
  assert.equal(exit.plan_sha256,ctx.digest);
  assert.equal(exit.id,job.id);
  if(exit.code!==0||exit.timed||exit.signal||exit.error)throw Error('子进程未确认正常退出');
  const bytes=fs.readFileSync(path.join(attempt,'replay.json'));
  const verified=fs.readFileSync(path.join(attempt,'verified.json'));
  assert.equal(exit.replay_sha256,sha(bytes));
  assert.equal(exit.verified_sha256,sha(verified));
  const replay=JSON.parse(bytes), m=replay.meta;
  assert.equal(m.initial_sha256,job.initial);
  assert.equal(sha(json(replay.frames[0])),job.initial);
  assert.equal(m.runtime_sha256,ctx.p.runtime_sha256);
  assert.equal(m.rngKeySha256,ctx.p.key_sha256);
  assert.deepEqual(m.entrants.map(e=>[e.id,e.sha256]),job.seats.map(id=>[id,ctx.entries.get(id).sha256]));
  assert.ok(m.requestedSeed===job.map.requested&&m.h===job.map.size&&m.maxTurns===ctx.p.cap&&m.seed===job.map.terrain);
  assert.ok(m.budgetMs===BUDGET.actMs&&m.faultLimit===50);
  const result={id:job.id,seats:job.seats,...replayResult(replay),replay_sha256:sha(bytes)};
  assert.deepEqual(result,JSON.parse(verified));
  return result;
}

// Shared isolated-process deployment, also used by independent deadline gates.
export async function supervise(program,args,log,deadline=BUDGET.matchMs){
  const env={...process.env};delete env.NODE_OPTIONS;
  const fd=fs.openSync(log,'wx'), start=performance.now();
  let timed=false,timer;
  try{
    const child=spawn(process.execPath,[program,...args],{env,windowsHide:true,stdio:['ignore',fd,fd]});
    timer=setTimeout(()=>{timed=true;child.kill('SIGKILL');},deadline);
    return await new Promise(resolve=>{
      let failure=null;
      child.on('error',e=>{failure=e.code||e.message;});
      child.once('close',(code,signal)=>resolve({code,signal,error:failure,timed:timed||performance.now()-start>=deadline}));
    });
  }finally{clearTimeout(timer);fs.closeSync(fd);}
}

function technical(log,exit){
  if(exit.timed)return 'match-deadline';
  const detail=fs.existsSync(log)?fs.readFileSync(log,'utf8'):'';
  if(/heap out of memory|heap limit|ERR_WORKER_OUT_OF_MEMORY/i.test(detail))return 'oom';
  if(detail.includes('启动故障'))return 'initialization';
  return detail.includes('决策超时')||detail.includes('Script execution timed out')?'turn-timeout':'child-failure';
}

export async function runJob(dir,digest,job,attempt){
  const log=path.join(attempt,'child.log');
  const exit={...await supervise(path.join(ROOT,'child.mjs'),[dir,digest,job.id,attempt],log),
    plan_sha256:digest,id:job.id};
  if(exit.code===0&&!exit.timed&&!exit.signal&&!exit.error){
    try{
      exit.replay_sha256=sha(fs.readFileSync(path.join(attempt,'replay.json')));
      exit.verified_sha256=sha(fs.readFileSync(path.join(attempt,'verified.json')));
    }catch(error){
      exit.error='missing-result';
      console.error(job.id,error.message);
    }
  }
  write(path.join(attempt,'exit.json'),exit);
  return exit;
}

export async function batch(dir,digest){
  const ctx=load(dir,digest);
  const fd=fs.openSync(path.join(dir,'host.lock'),'wx');
  try{
    fs.writeSync(fd,json({pid:process.pid,plan_sha256:digest}));
    const results=[];
    for(const job of ctx.p.jobs){
      const attempt=path.join(dir,job.id), log=path.join(attempt,'child.log'), receipt=path.join(attempt,'exit.json');
      let exit;
      if(fs.existsSync(attempt)){
        try{
          exit=read(receipt);
          assert.equal(exit.plan_sha256,digest);
          assert.equal(exit.id,job.id);
          assert.ok(typeof exit.timed==='boolean'&&(exit.code===null||Number.isInteger(exit.code)));
        }catch(error){
          const entry={id:job.id,kind:'unconfirmed-child-exit',result:null};
          results.push(entry);console.log(json(entry));console.error(job.id,error.message);continue;
        }
      }else{
        fs.mkdirSync(attempt);
        exit=await runJob(dir,digest,job,attempt);
      }
      if(exit.code!==0||exit.timed||exit.signal||exit.error){
        results.push({id:job.id,kind:technical(log,exit),result:null});
      }else {
        try{results.push(archive(attempt,ctx,job,exit));}
        catch(error){results.push({id:job.id,kind:'invalid-receipt-or-replay',result:null});console.error(job.id,error.message);}
      }
      console.log(json(results.at(-1)));
    }
    return {version:VARIANT,kind:ctx.p.kind,cap:ctx.p.cap,mode:ctx.p.mode,plan_sha256:digest,results};
  }finally {fs.closeSync(fd);fs.unlinkSync(path.join(dir,'host.lock'));}
}

export function publicKey(file){
  if(!file)return randomBytes(32);
  return fs.readFileSync(file);
}
