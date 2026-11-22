import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {BUDGET} from './budget.mjs';
import {ROOT,freeze,load,json,read,write,sha,batch,archive,publicKey,replayResult,runJob} from './match.mjs';

const [action,...args]=process.argv.slice(2);
const specs={
  practice:['seeds','size','turns','out','rng-key','permutations'],
  'host-prepare':['roster','roster-sha256','seeds','size','out','rng-key','turns','permutations'],
  'host-run':['run','plan-sha256'],
  preflight:['out'],
  'verify-replay':['replay'],
  'verify-run':['run','plan-sha256'],
  reproduce:['run','plan-sha256','id','out'],
  submit:['run','plan-sha256','out'],
};

function sources(){
  const roster=read(path.join(ROOT,'opponents/roster.json'));
  return [{id:'current',name:'当前稿',api:'modern',bytes:fs.readFileSync('bot.js')},...roster.map(item=>({
    ...item,api:'show1',bytes:fs.readFileSync(path.join(ROOT,'opponents',item.id+'.js'))}))];
}

function settings(v){
  const seeds=(v.seeds??'11').split(',').map(part=>/^\d+$/.test(part)?Number(part):NaN);
  const size=Number(v.size??'18');
  assert.ok(seeds.length<=32&&new Set(seeds).size===seeds.length&&seeds.every(n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff),'非法或重复种子');
  assert.ok([14,18,22].includes(size),'地图尺寸为14、18或22');
  const cap=Number(v.turns??BUDGET.maxTurns), mode=v.permutations??'rotate';
  assert.ok([600,BUDGET.maxTurns].includes(cap)&&['all','rotate'].includes(mode),'回合仅600或1800，排列仅rotate或all');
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
  // The report is a rebuildable summary. Immutable evidence lives in per-job receipts.
  const tmp=name+'.'+process.pid+'.tmp';
  write(tmp,result);fs.renameSync(tmp,name);
  console.log(json({cap:result.cap,mode:result.mode,games:result.results.length,
    clean:result.results.filter(r=>r.result!==null).length,plan_sha256:digest}));
  return result.results.every(r=>r.result!==null);
}

async function main(){
  if(!action||action==='help'){console.log(Object.keys(specs).join(' · '));return;}
  assert.ok(Object.hasOwn(specs,action),'未知命令');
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
  if(action==='submit'){
    const dir=path.resolve(v.run),{ctx,results}=verified(dir,v['plan-sha256']);
    assert.equal(ctx.p.kind,'practice');
    const bot=fs.readFileSync('bot.js'), entry=ctx.entries.get('current');
    assert.equal(sha(bot),entry.sha256,'当前 bot.js 已改变，请先复核当前稿');
    const out=path.resolve(v.out);fs.mkdirSync(out);
    fs.writeFileSync(path.join(out,'bot.js'),bot,{flag:'wx'});
    const {jobs,key_sha256,authors,...config}=ctx.p;
    write(path.join(out,'receipt.json'),{bot_sha256:entry.sha256,plan_sha256:v['plan-sha256'],
      config,authors,key_sha256,results});
    console.log(json({submitted:entry.sha256,games:results.length,practice_cap:ctx.p.cap}));
    return;
  }
  const dir=path.resolve(v.out);
  const config=settings(v);
  if(action==='host-prepare'){
    const rosterPath=path.resolve(v.roster),raw=fs.readFileSync(rosterPath);
    assert.equal(sha(raw),v['roster-sha256'],'名单未冻结或摘要不同');
    assert.ok(v['rng-key'],'主持输入必须指定保存于本机的独立密钥');
    const copies=JSON.parse(raw).map(item=>{
      assert.match(item.sha256??'',/^[a-f0-9]{64}$/,'名单须声明稿件原字节哈希');
      return {...item,bytes:fs.readFileSync(path.resolve(path.dirname(rosterPath),item.source))};
    });
    const digest=freeze(dir,copies,config.seeds,config.size,config.cap,config.mode,publicKey(v['rng-key']),'host');
    console.log(json({plan_sha256:digest,roster_sha256:sha(raw)}));return;
  }
  const preflight=action==='preflight';
  const digest=freeze(dir,sources(),config.seeds,config.size,preflight?1:config.cap,config.mode,publicKey(v['rng-key']),
    preflight?'preflight':'practice');
  console.log(json({plan_sha256:digest}));
  if(!await run(dir,digest))process.exitCode=2;
}

main().catch(error=>{console.error(error.message);process.exitCode=1;});
