import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {runMatch,mapData} from './eval.mjs';
import {summary,feedback,writeReports} from './reports.mjs';
import {reportKey,existing,createBatch,append,listReports} from './journal.mjs';
import {saveCandidate} from './ledger.mjs';
import {sha256} from '../common/lib/paths.mjs';
export async function execute(ctx,{entry,stage,sourceFile,config,budget}){
 const source=readFileSync(sourceFile),digest=saveCandidate(entry,source).sha256;
 const key=reportKey(stage,digest,config),directory=join(entry,'evaluations',stage),prior=existing(directory,key);
 if(prior){console.log('PASS reuse '+join(prior.directory,'report.json'));return prior.report;}
 const chart=mapData(ctx),seats=config.seats??[0,1];let plan=[];
 if(stage==='practice'){const pool=ctx.opponents.opponents.filter(o=>o.groups.includes('practice'));if(pool.length<3)throw new Error('practice pool needs at least 3 public opponents');for(const [index,seed] of [12010,12011,12012].entries())for(const seat of seats)plan.push({opponentId:pool[index%pool.length].id,seed,size:chart.public[index].grid.length,seat});}
 else{const selected=config.opponents?ctx.opponents.opponents.filter(o=>config.opponents.includes(o.id)):ctx.opponents.opponents.filter(o=>o.groups.includes(config.group));for(const op of selected)for(const seed of config.seeds)for(const size of config.sizes)for(const seat of seats)plan.push({opponentId:op.id,seed,size,seat});}
 if(!plan.length)throw new Error('no valid public maps for requested challenge');
 if(plan.length>budget.maxGames)throw new Error('single batch exceeds '+budget.maxGames+' games');
 const {dir}=createBatch(directory),replays=join(dir,'replays');mkdirSync(replays);
 const games=[];
 for(const [index,item] of plan.entries()){const result=await runMatch(ctx,{sourceFile,opponentId:item.opponentId,seed:item.seed,size:item.size,seat:item.seat,budget});const replayFile='replays/'+String(index+1).padStart(4,'0')+'.json';writeFileSync(join(dir,replayFile),JSON.stringify(result.replay)+'\n',{flag:'wx'});games.push({...result.stats,index:index+1,replay:replayFile,mapKey:item.seed+':'+item.size});console.log((index+1)+'/'+plan.length+' '+result.stats.outcome+' '+item.opponentId+' seed='+item.seed);}
 const metrics={waits:games.reduce((n,g)=>n+g.metrics.waits,0),staticNoOps:games.reduce((n,g)=>n+g.metrics.staticNoOps,0),splitMoves:games.reduce((n,g)=>n+g.metrics.splitMoves,0),lowestGuard:Math.min(...games.map(g=>g.metrics.lowestOwnGeneralArmy??Infinity)),supplyDisconnectedCellTurns:games.reduce((n,g)=>n+g.metrics.supplyDisconnectedCellTurns,0)};
 const report={schema:'cricket-arena/authoring-v3/report/1',stage,key,source:{sha256:digest,path:'bot.js'},rule:ctx.profile.rules,core:ctx.profile.coreSha256,opponentManifest:ctx.opponents.version,config:{opponents:[...new Set(plan.map(x=>x.opponentId))],seeds:[...new Set(plan.map(x=>x.seed))],sizes:[...new Set(plan.map(x=>x.size))],seats},games,seeds:[...new Set(plan.map(x=>x.seed))],summary:summary(games),metrics,feedback:feedback(games,config.parentReport??null,metrics)};
 report.reportSha256=sha256(JSON.stringify({...report,reportSha256:null}));
 writeReports(dir,report);
 append(entry,{kind:'evaluation',stage,key,sourceSha256:digest,report:join('evaluations',stage,dir.slice(dir.lastIndexOf('\\')+1),'report.json'),at:new Date().toISOString()});
 console.log('PASS report '+join(dir,'report.json'));return report;
}
export function threshold(ctx,entry){const reports=listReports(entry,'challenge'),versions=new Set(),seeds=new Set(),seats=new Set(),groups=new Set();let games=0;for(const item of reports){const valid=item.report.games.filter(g=>g.outcome!=='invalid');if(!valid.length)continue;versions.add(item.report.source.sha256);for(const g of valid){seeds.add(g.seed);seats.add(g.seat);groups.add(g.opponentId);}games+=valid.length;}return {versions:versions.size,games,seeds:seeds.size,seats:seats.size,groups:groups.size,meets:versions.size>=ctx.policy.minimumDistinctVersions&&games>=ctx.policy.minimumChallengeGames&&seeds.size>=ctx.policy.minimumSeeds&&seats.size===2&&groups.size>=ctx.policy.minimumOpponentGroups};}

