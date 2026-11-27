import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import * as D from './driver.mjs';
import {BUDGET} from './budget.mjs';
import {freeze,load,json,read,write,sha,batch,archive,publicKey,replayResult,runJob} from './match.mjs';

const [action,...args]=process.argv.slice(2);
const specs={
  'host-prepare':['roster','roster-sha256','seeds','size','out','rng-key','turns','permutations'],
  'host-run':['run','plan-sha256'],
  'verify-replay':['replay'],
  'verify-run':['run','plan-sha256'],
  reproduce:['run','plan-sha256','id','out'],
};

function settings(v){
  const seeds=(v.seeds??'11').split(',').map(part=>/^\d+$/.test(part)?Number(part):NaN);
  const size=String(v.size??'');
  assert.ok(seeds.length<=32&&new Set(seeds).size===seeds.length&&seeds.every(n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff),'非法或重复种子');
  assert.ok(D.MAPS.includes(size),'地图/组别必须是 '+D.MAPS.join('、'));
  const cap=Number(v.turns??D.CAPS.at(-1)), mode=v.permutations??'rotate';
  assert.ok(D.CAPS.includes(cap)&&['all','rotate'].includes(mode),'回合上限仅 '+D.CAPS.join('/')+'，排列仅rotate或all');
  return {seeds,size,cap,mode};
}

function verified(dir,digest){
  const ctx=load(dir,digest),results=[];
  for(const job of ctx.p.jobs){
    const attempt=path.join(dir,job.id);
    results.push(archive(attempt,ctx,job,read(path.join(attempt,'exit.json'))));
  }
  return {ctx,results};
}

async function run(dir,digest){
  const result=await batch(dir,digest);
  const name=path.join(dir,'report.json');
  const tmp=name+'.'+process.pid+'.tmp';
  write(tmp,result);fs.renameSync(tmp,name);
  console.log(json({cap:result.cap,mode:result.mode,games:result.results.length,
    clean:result.results.filter(r=>r.result!==null).length,plan_sha256:digest}));
  return result.results.every(r=>r.result!==null);
}

async function main(){
  if(!action||action==='help'){console.log(Object.keys(specs).join(' · '));return;}
  assert.ok(Object.hasOwn(specs,action),'未知命令 '+action);
  const {values:v}=parseArgs({args,options:Object.fromEntries(specs[action].map(s=>[s,{type:'string'}]))});
  if(action==='verify-replay'){console.log(json(replayResult(read(v.replay))));return;}
  if(action==='host-run'){if(!await run(path.resolve(v.run),v['plan-sha256']))process.exitCode=2;return;}
  if(action==='verify-run'){
    const {results}=verified(path.resolve(v.run),v['plan-sha256']);
    console.log(json({verified:results.length,actions_and_terminal:'all'}));return;
  }
  if(action==='reproduce'){
    const dir=path.resolve(v.run),ctx=load(dir,v['plan-sha256']),job=ctx.p.jobs.find(j=>j.id===v.id);
    assert.ok(job,'任务未登记');
    const original=path.join(dir,job.id), expected=archive(original,ctx,job,read(path.join(original,'exit.json')));
    const out=path.resolve(v.out);fs.mkdirSync(out);
    const receipt=await runJob(dir,v['plan-sha256'],job,out);
    const got=archive(out,ctx,job,receipt);
    for(const k of ['actions_sha256','terminal_sha256','turns','winner','ranks'])assert.deepEqual(got[k],expected[k],k);
    console.log(json({id:job.id,source_rerun:true,actions_sha256:got.actions_sha256,terminal_sha256:got.terminal_sha256}));
    return;
  }
  assert.equal(action,'host-prepare');
  const dir=path.resolve(v.out);
  const config=settings(v);
  const rosterPath=path.resolve(v.roster),raw=fs.readFileSync(rosterPath);
  assert.equal(sha(raw),v['roster-sha256'],'名单未冻结或摘要不同');
  assert.ok(v['rng-key'],'主持输入必须指定保存于本机的独立密钥');
  const copies=JSON.parse(raw).map(item=>{
    assert.match(item.sha256??'',/^[a-f0-9]{64}$/,'名单须声明稿件原字节哈希');
    return {...item,bytes:fs.readFileSync(path.resolve(path.dirname(rosterPath),item.source))};
  });
  const digest=freeze(dir,copies,config.seeds,config.size,config.cap,config.mode,publicKey(v['rng-key']),'host');
  console.log(json({plan_sha256:digest,roster_sha256:sha(raw)}));
}

main().catch(error=>{console.error(error.message);process.exitCode=1;});
