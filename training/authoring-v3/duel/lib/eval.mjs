import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {WorkerSlot} from '../engine/worker-host.mjs';
import {projectOld,oldToAction,sha256} from '../engine/project.mjs';
import {opponent} from './policy.mjs';
const require=createRequire(import.meta.url);
export function mapData(ctx){return JSON.parse(readFileSync(resolve(ctx.root,'engine/maps.json'),'utf8'));}
function gridFor(ctx,size,seed){
 const map=mapData(ctx).public.find(m=>m.seed===seed&&m.grid.length===size);
 if(map)return {grid:map.grid,terrainSeed:seed,source:'public-practice'};
 const old=require(resolve(ctx.root,'engine/legacy/upstream/core.cjs'));
 const minimum=Math.max(4,Math.floor(size*.6));
 for(let attempt=0;attempt<16;attempt++){
  const terrainSeed=(seed+Math.imul(attempt,0x9e3779b9))>>>0;let state;
  try{state=old.createGame({n:2,size,seed:terrainSeed});}catch(error){continue;}
  const blue=state.owner.indexOf(0),red=state.owner.indexOf(1);
  const manhattan=Math.abs(Math.floor(blue/size)-Math.floor(red/size))+Math.abs(blue%size-red%size);
  if(manhattan<minimum)continue;
  const walk=old._bfsDist(blue,red,i=>state.owner[i]!==-2,size,size);
  if(!Number.isFinite(walk)||walk<minimum)continue;
  const grid=Array.from({length:size},(_,r)=>Array.from({length:size},(_,c)=>{const i=r*size+c;return state.isGeneral[i]?state.owner[i]+1:state.isCity[i]?state.army[i]:state.owner[i]===-2?-2:0;}));
  return {grid,terrainSeed,source:'show1-v1.2/checked-spawns-v1'};
 }
 throw new Error('public diagnostic seed has no valid map');
}
function validAction(action,obs){
 if(!Array.isArray(action)||action.length!==5||!action.every(Number.isInteger))return false;
 const [pass,r,c,d,split]=action,H=obs.armies.length,W=obs.armies[0].length;
 return (pass===0||pass===1)&&(split===0||split===1)&&r>=0&&r<H&&c>=0&&c<W&&d>=0&&d<4;
}
function actionEffects(action,obs){
 if(!action||action[0]===1)return {wait:1,noop:0,split:0};
 const [pass,r,c,d,split]=action,H=obs.armies.length,W=obs.armies[0].length;
 const nr=r+[-1,1,0,0][d],nc=c+[0,0,-1,1][d];
 const noop=!obs.owned_cells[r][c]||obs.armies[r][c]<=1||nr<0||nr>=H||nc<0||nc>=W||obs.mountains[nr][nc]||obs.structures_in_fog[nr][nc];
 return {wait:0,noop:noop?1:0,split:split?1:0};
}
export async function runMatch(ctx,{sourceFile,opponentId,seed,size,seat,budget}){
 const op=opponent(ctx,opponentId),map=gridFor(ctx,size,seed);
 const core=require(resolve(ctx.root,'engine/core',(ctx.profile.rules==='supply'?'supply':'standard')+'.cjs'));
 const state=core.createGame(map.grid);
 const seedBase=(()=>{let h=2166136261;for(const ch of String(sha256(readFileSync(sourceFile)))+':'+seed){h=Math.imul(h^ch.charCodeAt(0),16777619);}return h>>>0;})();
 const own=new WorkerSlot(resolve(ctx.root,'engine/author-worker.cjs'),{sourceFile,seed:seedBase},budget.turnMs);
 const ref=new WorkerSlot(resolve(ctx.root,'engine/opponent-worker.cjs'),{sourceFile:resolve(ctx.root,op.path),seed:(seed^Math.imul(seat+1,0x9e3779b9))>>>0},budget.turnMs);
 await Promise.all([own.ready(),ref.ready()]);
 const digest=createHash('sha256'),frames=[core.frame(state)],faults=[];
 const metrics={waits:0,staticNoOps:0,splitMoves:0,supplyDisconnectedCellTurns:0,lowestOwnGeneralArmy:null};
 const trajectory=[];let nextQuarter=1;
 try{
  while(state.winner<0&&state.turn<budget.maxTurns){
   const obs=[core.observe(state,0),core.observe(state,1)];
   const ownObs=obs[seat];
   const general=[].concat(...ownObs.generals.map((row,r)=>row.map((v,c)=>v&&ownObs.owned_cells[r][c]?ownObs.armies[r][c]:null))).filter(v=>v!==null)[0];
   if(general!==undefined&&general!==null)metrics.lowestOwnGeneralArmy=Math.min(metrics.lowestOwnGeneralArmy??general,general);
   if(ownObs.supplied_own_cells)metrics.supplyDisconnectedCellTurns+=ownObs.owned_cells.flat().filter((v,i)=>v&&!ownObs.supplied_own_cells.flat()[i]).length;
   const [authorResult,opponentResult]=await Promise.allSettled([own.act({observation:ownObs}),ref.act({view:projectOld(obs[1-seat],1-seat,budget.maxTurns)})]);
   if(authorResult.status==='rejected'){faults.push({seat,phase:'act',turn:state.turn,kind:'author',message:String(authorResult.reason?.message??authorResult.reason)});break;}
   if(opponentResult.status==='rejected'){faults.push({seat:1-seat,phase:'act',turn:state.turn,kind:'opponent',message:String(opponentResult.reason?.message??opponentResult.reason)});break;}
   const authorAction=authorResult.value.action;
   if(!validAction(authorAction,ownObs)){faults.push({seat,phase:'act',turn:state.turn,kind:'author',message:'invalid action encoding or coordinates'});break;}
   const effect=actionEffects(authorAction,ownObs);metrics.waits+=effect.wait;metrics.staticNoOps+=effect.noop;metrics.splitMoves+=effect.split;
   const other=oldToAction(opponentResult.value.action,obs[1-seat].armies.length,obs[1-seat].armies[0].length)??[1,0,0,0,0];
   const pair=seat===0?[authorAction,other]:[other,authorAction];
   digest.update(JSON.stringify(pair)+'\n');core.step(state,pair);frames.push(core.frame(state));
   const limit=budget.maxTurns*nextQuarter/4;
   if(state.turn>=limit&&nextQuarter<4){const view=core.observe(state,seat);trajectory.push({turn:state.turn,land:view.owned_land_count,enemyLand:view.opponent_land_count,army:view.owned_army_count,enemyArmy:view.opponent_army_count});nextQuarter++;}
  }
 }catch(error){faults.push({seat:null,phase:'engine',turn:state.turn,kind:'engine',message:String(error.message||error)});}
 finally{await Promise.all([own.stop(),ref.stop()]);}
 const ownView=core.observe(state,seat),outcome=faults.length?'invalid':state.winner<0?'draw':state.winner===seat?'win':'loss';
 trajectory.push({turn:state.turn,land:ownView.owned_land_count,enemyLand:ownView.opponent_land_count,army:ownView.owned_army_count,enemyArmy:ownView.opponent_army_count});
 const stats={opponentId,opponentGroup:op.calibrationGroup??'unranked',opponentSha256:op.sha256,seed,size,seat,mapSource:map.source,terrainSeed:map.terrainSeed,mapSha256:sha256(JSON.stringify(map.grid)),turns:state.turn,winner:faults.length?null:state.winner,outcome,reason:faults.length?'fault':outcome==='draw'?'turn_limit':'general_capture',land:[ownView.owned_land_count,ownView.opponent_land_count],army:[ownView.owned_army_count,ownView.opponent_army_count],actionSha256:digest.digest('hex'),faults,metrics,trajectory,capturedGeneral:outcome==='win'&&state.winner===seat};
 return {stats,replay:{title:'public challenge '+op.id,width:size,height:size,frames,rules:ctx.profile.rules,result:faults.length?'fault':outcome}};
}

