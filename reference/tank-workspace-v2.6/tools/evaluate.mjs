import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {dirname,relative,resolve,sep,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runBrawl,BRAWL_VERSION} from '../engine/src/core/brawl.js';
import {BRAWL_MAPS} from '../engine/src/core/brawl-maps.js';
import {createStrictLocalAdapter} from '../engine/src/runner/strict-adapter.js';
import {validateBrawlReplay} from '../engine/src/runner/brawl-replay.js';
import {root,hash,safePath,checkWorkspace,trainingRoster} from './paths.mjs';

const help=`作者评测（在独立工作区运行，无需 npm 安装）
node tools/evaluate.mjs --bot entries/my-bot/bot.js --opponents basic|baseline|三个允许ID --seeds 2,7 --slots 0,1,2,3 --maps crossroads,islands,ruins --out entries/my-bot/practice
basic：三个基础陪练；baseline：冻结四名参赛者的四种三人组合。
正常输局退出0；接口/超时/对手失败退出1。没有最低胜率要求。`;

export async function evaluate(argv){
 const args={};
 for(let i=0;i<argv.length;i++){
  const key=argv[i];if(key==='--help'){console.log(help);return;}
  if(!['--bot','--opponents','--seeds','--slots','--maps','--out'].includes(key)||!argv[i+1]||argv[i+1].startsWith('--'))throw new Error(help);
  if(Object.hasOwn(args,key.slice(2)))throw new Error(`参数重复：${key}`);
  args[key.slice(2)]=argv[++i];
 }
 if(!args.bot)throw new Error(help);
 checkWorkspace();const policy=trainingRoster();
 const botPath=safePath(args.bot),relativeBot=relative(root,botPath).split(sep).join('/');
 if(!/^entries\/[a-z][a-z0-9-]{0,39}\/[a-zA-Z0-9_.-]+\.js$/.test(relativeBot))throw new Error('bot 必须是 entries/<自己的英文代号>/<文件>.js');
 if(policy.allowedOpponents.some(opponent=>resolve(root,opponent.path)===botPath))throw new Error('不能把冻结对手作为自己的提交');
 const ownDir=dirname(botPath);
 if(policy.allowedOpponents.some(opponent=>dirname(resolve(root,opponent.path))===ownDir))throw new Error('请使用自己的新作品目录');
 const out=safePath(args.out||join(relative(root,ownDir),'evaluation-'+(args.opponents==='baseline'?'baseline':'basic')),ownDir);
 const integers=(text,max)=>{const values=text.split(',');if(values.some(value=>!/^\d+$/.test(value)))throw new Error('种子和槽位必须是非负整数');const numbers=values.map(Number);if(numbers.some(value=>!Number.isSafeInteger(value)||value>max)||new Set(numbers).size!==numbers.length)throw new Error('数值越界或重复');return numbers;};
 const seeds=integers(args.seeds||'2,7',4294967295),slots=integers(args.slots||'0,1,2,3',3);
 const maps=(args.maps||BRAWL_MAPS.map(map=>map.id).join(',')).split(',');
 if(maps.some(id=>!BRAWL_MAPS.some(map=>map.id===id))||new Set(maps).size!==maps.length)throw new Error('地图 ID 不合法或重复');
 const tier=args.opponents||'basic';let teams;
 if(tier==='basic')teams=[policy.allowedOpponents.filter(opponent=>opponent.tier==='basic-practice')];
 else if(tier==='baseline'){
  const pool=policy.allowedOpponents.filter(opponent=>opponent.tier==='fixed-competitor');
  teams=pool.map((_,skip)=>pool.filter((__,index)=>index!==skip));
 }else{
  const ids=tier.split(',');if(ids.length!==3||new Set(ids).size!==3)throw new Error('指定三名不同的允许对手 ID');
  teams=[ids.map(id=>{const opponent=policy.allowedOpponents.find(row=>row.id===id);if(!opponent)throw new Error(`对手不在固定名单：${id}`);return opponent;})];
 }
 const source=readFileSync(botPath,'utf8');
 // 提前触发静态/初始化检查，坏提交不会被误记为正常输局。
 createStrictLocalAdapter(source).dispose();
 const plan=[];for(const team of teams)for(const mapId of maps)for(const seed of seeds)for(const slot of slots)plan.push({team,mapId,seed,slot});
 mkdirSync(out,{recursive:true});
 // 使用新批次目录，防止较小测试覆盖报告后留下旧回放造成混淆。
 const stamp=new Date().toISOString().replace(/[:.]/g,'-');
 const batch=join(out,`${stamp}-${process.pid}`);mkdirSync(batch);
 const write=(name,data)=>writeFileSync(safePath(join(relative(root,batch),name),ownDir),data,{flag:'wx'});
 const matches=[];
 for(const [caseIndex,{team,mapId,seed,slot}] of plan.entries()){
  const players=team.map(opponent=>({...opponent,source:readFileSync(safePath(opponent.path),'utf8')}));
  players.splice(slot,0,{id:'entrant',name:relativeBot,path:relativeBot,sha256:hash(source),source});
  const replay=await runBrawl({mapId,seed,botSources:players.map(player=>player.source),adapterFactory:createStrictLocalAdapter});
  validateBrawlReplay(replay);
  const side=Object.keys(replay.meta.seatSlots).find(id=>replay.meta.seatSlots[id]===slot);
  const errors=replay.events.filter(event=>['error','timeout'].includes(event.kind));
  const outcome=errors.length?'invalid':replay.winners.includes(side)?replay.winners.length===1?'win':'draw':'loss';
  const replayFile=`case-${String(caseIndex+1).padStart(4,'0')}.replay.json`;
  replay.names=Object.fromEntries(Object.entries(replay.meta.seatSlots).map(([id,index])=>[id,players[index].name]));
  const row={caseIndex:caseIndex+1,mapId,seed,slot,side,opponents:team.map(opponent=>opponent.id),ticks:replay.frames.length,
   outcome,ranking:replay.ranking.find(player=>player.id===side),errors,replay:replayFile};
  matches.push(row);write(replayFile,JSON.stringify(replay));console.log(`${caseIndex+1}/${plan.length} ${mapId} seed=${seed} slot=${slot} ${outcome}`);
 }
 const summary={matches:matches.length,wins:matches.filter(row=>row.outcome==='win').length,draws:matches.filter(row=>row.outcome==='draw').length,
  losses:matches.filter(row=>row.outcome==='loss').length,invalid:matches.filter(row=>row.outcome==='invalid').length};
 const report={engineVersion:BRAWL_VERSION,runtimeRevision:'sync-contract-2026-10-12',policyId:policy.policyId,
  rawActionContractChecked:true,entrant:{path:relativeBot,sha256:hash(source)},opponentTier:tier,
  opponents:[...new Set(teams.flat())].map(({id,path,sha256})=>({id,path,sha256})),config:{maps,seeds,slots},summary,matches};
 write('report.json',JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(summary));console.log(`报告：${relative(root,join(batch,'report.json'))}`);
 return report;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const report=await evaluate(process.argv.slice(2));if(report?.summary.invalid)process.exitCode=1;}catch(error){console.error(error.message);process.exitCode=1;}
}
