import {createHash} from 'node:crypto';
export const sha256=value=>createHash('sha256').update(value).digest('hex');
export const DIRS=[[-1,0],[1,0],[0,-1],[0,1]];
export function projectOld(observation,seat,maxTurns){
 const row=field=>observation[field];
 const flat=field=>row(field).flatMap(line=>line.map(Boolean));
 const fog=flat('fog_cells'), mountains=flat('mountains'), structures=flat('structures_in_fog');
 const owned=flat('owned_cells'),opponent=flat('opponent_cells'),castles=flat('castles'),generals=flat('generals');
 return {apiVersion:'aob-generals-bot/1',rulesVersion:'aob-generals-ffa-1.0.0',mode:'ffa',players:2,maxTurns,
  rules:{generalTrade:false,fogRadius:1,structureGrowthEvery:2,landGrowthEvery:50,diagonalMovement:false},
  h:observation.armies.length,w:observation.armies[0].length,turn:observation.timestep,player:seat,
  armies:observation.armies.flat(),land:observation.owned_land_count,army:observation.owned_army_count,
  enemy_land:observation.opponent_land_count,enemy_army:observation.opponent_army_count,
  owned,opponent,neutral:flat('neutral_cells'),fog,mountains,structures_in_fog:structures,castles,generals,
  visible:fog.map((f,index)=>!f&&!structures[index]),
  owners:fog.map((f,index)=>f?-3:mountains[index]?-2:owned[index]?seat:opponent[index]?1-seat:-1)};
}
export function oldToAction(action,h,w){
 if(action===null)return null;
 if(!Array.isArray(action)||action.length!==4||!action.every(Number.isInteger))return null;
 const [r,c,d,s]=action;if(r<0||r>=h||c<0||c>=w||d<0||d>3)return null;
 return [0,r,c,d,Number(s)];
}

