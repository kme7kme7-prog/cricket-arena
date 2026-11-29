import os from 'node:os';
import path from 'node:path';
import {checkWorkspace,policy,tierRoster,TIERS,entryDir,hash,readCandidate,root} from './lib/common.mjs';
import {runStage,faultSummary} from './lib/batch.mjs';
import {sourceLedger,coverageCheck} from './lib/analysis.mjs';
import {timeLine} from './lib/timing.mjs';
import {summarizeRows} from './lib/scores.mjs';

const FLAGS=new Set(['entry','stage','sweep','focus','tier','seed','size','opponents','retry','mode','jobs']);
function usage(){return '用法: node tools/evaluate.mjs --entry <作品> --stage <practice|challenge> [--sweep version|iteration|full] [--focus key=value,...] [--tier ...] [--seed N] [--size 14|18|22] [--opponents id,...] [--jobs 1-16]';}
function validateCli(argv){
 for(let i=0;i<argv.length;i++){
  const token=argv[i];
  if(!token.startsWith('--'))throw new Error('多余的位置参数 '+token+'\n'+usage());
  const key=token.slice(2);
  if(!FLAGS.has(key))throw new Error('未知参数 '+token+'\n'+usage());
  if(argv[i+1]===undefined||argv[i+1].startsWith('--'))throw new Error(token+' 后面需要值\n'+usage());
  i++;
 }
 const out={};
 for(let i=0;i<argv.length;i+=2)out[argv[i].slice(2)]=argv[i+1];
 return out;
}
const pct=v=>v===null||v===undefined?'-':(v*100).toFixed(1)+'%';
function opponentHome(tiers,id){for(const tier of TIERS)if((tiers.get(tier)||[]).some(o=>o.id===id))return tier;return null;}
function jobsForOpponents(tier,seed,size,ids){return ids.map(opponent=>({tier,seed,size,opponents:[opponent],opponent}));}
function iterationSweepPlan(cfg,tiers){
 const out=[];
 for(const tier of TIERS){
  const pairs=cfg.iterationSweep.latinSquare[tier];
  for(const [seed,size] of pairs)out.push(...jobsForOpponents(tier,seed,size,tiers.get(tier).map(o=>o.id)));
 }
 return out;
}
function parseFocus(raw){
 const focus={};
 for(const part of String(raw).split(',').map(s=>s.trim()).filter(Boolean)){
  const at=part.indexOf('=');
  if(at<=0)throw new Error('--focus 需要逗号分隔 key=value');
  const key=part.slice(0,at),value=part.slice(at+1);
  if(!['seed','size','tier','opponent'].includes(key))throw new Error('--focus 只支持 seed/size/tier/opponent');
  if(!value||focus[key]!==undefined)throw new Error('--focus '+key+' 缺失或重复');
  focus[key]=value;
 }
 if(!Object.keys(focus).length)throw new Error('--focus 不能为空');
 return focus;
}
function focusPlan(raw,cfg,tiers){
 const f=parseFocus(raw);
 const seeds=f.seed===undefined?cfg.challenge.seeds.list:[Number(f.seed)];
 const sizes=f.size===undefined?cfg.challenge.sizes:[Number(f.size)];
 if(seeds.some(s=>!cfg.challenge.seeds.list.includes(s)))throw new Error('--focus seed 必须是 '+cfg.challenge.seeds.list.join('/'));
 if(sizes.some(s=>!cfg.challenge.sizes.includes(s)))throw new Error('--focus size 必须是 '+cfg.challenge.sizes.join('/'));
 let ids=[];
 if(f.opponent!==undefined){
  const home=opponentHome(tiers,f.opponent);
  if(!home)throw new Error('--focus opponent 不在固定陪练名单：'+f.opponent);
  if(f.tier&&f.tier!==home)throw new Error('opponent='+f.opponent+' 属于 '+home);
  ids=[f.opponent];
 }else{
  const tierNames=f.tier?[f.tier]:TIERS;
  for(const tier of tierNames){
   if(!TIERS.includes(tier))throw new Error('--focus tier 只能是 rookie/midline/strong');
   ids.push(...tiers.get(tier).map(o=>o.id));
  }
 }
 const out=[];
 for(const seed of seeds)for(const size of sizes)for(const id of ids)out.push({tier:opponentHome(tiers,id),seed,size,opponents:[id],opponent:id});
 return out;
}
function plan(args,cfg){
 const tiers=tierRoster();
 if(args.focus){
  if(args.sweep||args.tier||args.opponents||args.seed!==undefined||args.size!==undefined)throw new Error('--focus 不能与 --sweep/--tier/--opponents/--seed/--size 叠加');
  return focusPlan(args.focus,cfg,tiers);
 }
 if(args.sweep==='version')return jobsForOpponents(null,cfg.iteration.seed,cfg.iteration.size,tiers?TIERS.flatMap(t=>tiers.get(t).map(o=>o.id)):[]);
 if(args.sweep==='iteration')return iterationSweepPlan(cfg,tiers);
 if(args.sweep==='full'){
  const out=[];
  for(const tier of TIERS)for(const seed of cfg.challenge.seeds.list)for(const size of cfg.challenge.sizes)
   out.push(...jobsForOpponents(tier,seed,size,tiers.get(tier).map(o=>o.id)));
  return out;
 }
 if(args.sweep)throw new Error('--sweep 只能是 version、iteration 或 full');
 let opponents=args.opponents?String(args.opponents).split(',').map(s=>s.trim()).filter(Boolean):null;
 if(args.tier){
  if(!TIERS.includes(args.tier))throw new Error('--tier 只能是 rookie/midline/strong');
  opponents=tiers.get(args.tier).map(o=>o.id);
 }
 if(!opponents)opponents=[tierRoster().get('rookie')[0].id];
 const seed=Number(args.seed??11),size=Number(args.size??18);
 return opponents.map(id=>({tier:opponentHome(tiers,id),seed,size,opponents:[id],opponent:id}));
}
function line(label,b){return '  '+label.padEnd(16)+' '+pct(b?.rate).padStart(6)+'  '+String(b?.games??0).padStart(3)+' 局';}
function lossEntries(done){
 const out=[];
 for(const item of done){
  const batchDir=item.report.batchDir;
  const opp=item.job.opponent||item.report.opponents?.[0]?.id||'?';
  const replays=new Map((item.report.replays||[]).map(r=>[r.id,r.file]));
  for(const g of item.report.games||[]){
   const seat=Array.isArray(g.seats)?g.seats.indexOf('current'):-1;
   if(seat<0||!Array.isArray(g.ranks))continue;
   const other=g.ranks[1-seat];
   if(g.ranks[seat]<other)continue;
   const tag=g.ranks[seat]===other?'draw':'loss';
   const rf=replays.get(g.id);
   const rel=rf&&batchDir?path.relative(root,path.join(batchDir,rf)).split(path.sep).join('/'):null;
   out.push({tag,id:g.id,size:g.size,opp,turns:g.turns,reason:g.reason,replay:rel});
  }
 }
 return out;
}
function compact(done){
 const rows=done.map(item=>({report:item.report}));
 const score=summarizeRows(rows);
 const games=done.flatMap(item=>item.report.games||[]);
 const faults=done.reduce((n,item)=>n+(item.report.faults||[]).length,0);
 const cached=done.filter(item=>item.report.cached).length;
 const fresh=done.length-cached;
 console.log('\n== 本次紧凑汇总 ==');
 console.log(line('总体',score));
 for(const tier of TIERS)console.log(line({rookie:'入门',midline:'中位线',strong:'强敌'}[tier],score.byTier[tier]));
 console.log(line('实战均分（中强）',score.competitive));
 for(const size of ['14','18','22'])if(score.bySize[size]?.games)console.log(line('size '+size,score.bySize[size]));
 console.log('  技术故障 '+faults+'；1800 到顶 '+games.filter(g=>g.reason==='turn-limit').length+' 局；缓存复用 '+cached+' 批，本轮新跑 '+fresh+' 批');
 const losses=lossEntries(done);
 if(losses.length){
  const shown=losses.slice(0,12).map(x=>x.id+'@'+x.size+' vs '+x.opp+' t'+x.turns+(x.tag==='draw'?' [draw]':'')+' ('+x.reason+')');
  const avgTurn=Math.round(losses.reduce((sum,x)=>sum+x.turns,0)/losses.length);
  const captureLosses=losses.filter(x=>x.reason!=='turn-limit').length;
  const turnLimitLosses=losses.length-captureLosses;
  const entry=done[0]?.report?.entry||'<entry>';
  console.log('  败局快报：均回合 '+avgTurn+'，斩将 '+captureLosses+' 局 / 到顶 '+turnLimitLosses+' 局；详细归因可运行 node tools/feedback.mjs --entry '+entry);
  console.log('  losses ('+losses.length+'): '+shown.join('；')+(losses.length>12?'；…另有 '+(losses.length-12)+' 局':''));
  if(losses[0].replay)console.log('  首个败局复盘: node tools/inspect-replay.mjs --replay '+losses[0].replay+' --turn '+Math.max(1,losses[0].turns-20)+' --seat 0');
 }
}
async function main(){
 const args=validateCli(process.argv.slice(2));
 checkWorkspace();
 if(!['practice','challenge'].includes(args.stage))throw new Error('--stage 只能是 practice 或 challenge');
 const mode=args.mode?String(args.mode):undefined;
 if(mode&&mode!=='rotate')throw new Error('双人交换先手只支持 --mode rotate');
 const attempt=args.retry?Number(args.retry):0;
 if(args.retry&&(!Number.isInteger(attempt)||attempt<1||attempt>99))throw new Error('--retry 需要 1–99');
 const cfg=policy(),jobs=plan(args,cfg);
 if(args.stage==='practice'&&(args.sweep||args.tier||args.focus))throw new Error('practice 不接受 sweep/tier/focus');
 const autoJobs=Math.max(2,Math.min(6,Math.floor((os.cpus().length||4)/2)));
 const concurrency=args.jobs!==undefined?Number(args.jobs):autoJobs;
 if(!Number.isInteger(concurrency)||concurrency<1||concurrency>16)throw new Error('--jobs 需要 1–16');
 if(jobs.length>1)console.log('并行评测：'+Math.min(concurrency,jobs.length)+' 路并发 × '+jobs.length+' 批（每批交换先手 2 局）。');
 const initialSource=readCandidate(args.entry).sha256;
 let total=0,faults=0,done=0,cursor=0;const completed=[],started=Date.now();
 async function one(job){
  const report=await runStage({entry:args.entry,stage:args.stage,seed:job.seed,size:job.size,opponents:job.opponents,attempt,mode});
  total+=report.games.length;faults+=report.faults.length;done++;completed.push({job,report});
  const detail=report.fault_details?.[0]||report.faults[0];
  console.log((job.opponent||job.tier||'batch').padEnd(10)+' seed '+String(job.seed).padEnd(5)+' size '+String(job.size).padEnd(3)+
   ' valid '+String(report.games.length).padStart(2)+' faults '+report.faults.length+' 得分率 '+pct(report.metrics.points/Math.max(1,report.metrics.comparisons))+
   (report.cached?' [cache]':' [new]')+
   (jobs.length>1?'  ['+done+'/'+jobs.length+' 批]':'')+(report.faults.length?'  首个故障 '+faultSummary(detail):''));
 }
 async function worker(){while(cursor<jobs.length)await one(jobs[cursor++]);}
 await Promise.all(Array.from({length:Math.min(concurrency,jobs.length)},worker));
 if(jobs.length>1){console.log('（sweep 用时 '+((Date.now()-started)/1000).toFixed(0)+' 秒）');compact(completed);}
 else if(completed.length){
  const losses=lossEntries(completed);
  if(losses.length)console.log('losses ('+losses.length+'): '+losses.map(x=>x.id+'@'+x.size+' vs '+x.opp+' t'+x.turns+(x.tag==='draw'?' [draw]':'')+' ('+x.reason+')').join('；'));
 }
 const dir=entryDir(args.entry),source=hash(readCandidate(args.entry).bytes);
 if(source!==initialSource)console.log('\n*** 注意：运行期间 bot.js 源文件已变化，本次结果对应启动时快照 ***');
 const me=sourceLedger(dir).find(row=>row.sha256===source);
 const coverage=coverageCheck(me,cfg,args.entry);
 console.log('\n本批有效局 '+total+'，技术故障 '+faults+'。当前源码（'+source.slice(0,12)+'）累计挑战 '+(me?.games??0)+'/'+cfg.challenge.minValidGames+' 局（缓存仅按同源码 SHA 复用）。');
 if(jobs.length>1){
  for(const check of coverage.checks)console.log('  '+(check.have>=check.need?'OK  ':'缺  ')+check.label+' '+check.have+'/'+check.need);
  if(coverage.gaps.length)console.log('还差 '+coverage.gaps.length+' 项；补齐最省事的是 node tools/evaluate.mjs --entry '+args.entry+' --stage challenge --sweep full（缓存会复用已完成批次）');
 }
 const clock=timeLine(dir,cfg);if(clock)console.log(clock);
 if(faults)process.exitCode=2;
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
