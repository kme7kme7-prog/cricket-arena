// swe2-1-max brawl v4: assertive aiming with distance-scaled lane threats.
const DD=[[0,-1],[1,0],[0,1],[-1,0]];
const MN=['up','right','down','left'];
let MEM=null;
function abs(v){return v<0?-v:v}
function cheb(a,b){const x=abs(a.x-b.x),y=abs(a.y-b.y);return x>y?x:y}
function insideCell(x,y){return x>=0&&y>=0&&x<26&&y<26}
function free(map,x,y){
 if(x<0||y<0||x>24||y>24)return false;
 for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){const c=map[y+dy]&&map[y+dy][x+dx];if(c!==0&&c!==4)return false}
 return true;
}
function covers(t,x,y){return x>=t.x&&x<t.x+2&&y>=t.y&&y<t.y+2}
function overlap(a,b){return a.x<b.x+2&&a.x+2>b.x&&a.y<b.y+2&&a.y+2>b.y}
function inZone(p,z){return p.x>=z.min&&p.y>=z.min&&p.x+1<=z.max&&p.y+1<=z.max}
function muzzle(x,y,d){if(d===0)return{x:x,y:y-1};if(d===1)return{x:x+2,y:y};if(d===2)return{x:x,y:y+2};return{x:x-1,y:y}}
function correctDirs(sx,sy,tx,ty){
 const v=sx-tx===0||sx-tx===1,h=sy-ty===0||sy-ty===1,out=[];
 if(v&&ty<sy)out.push(0);if(v&&ty>sy)out.push(2);
 if(h&&tx>sx)out.push(1);if(h&&tx<sx)out.push(3);
 return out;
}
function scanTarget(map,sx,sy,dir,target){
 let m=muzzle(sx,sy,dir),x=m.x,y=m.y,dx=DD[dir][0],dy=DD[dir][1];
 for(let dist=0;dist<32;dist++){
  if(!insideCell(x,y))return{type:'out',dist,x,y};
  if(target&&covers(target,x,y))return{type:'target',dist,x,y};
  const c=map[y][x];
  if(c===2)return{type:'steel',dist,x,y};
  if(c===1)return{type:'brick',dist,x,y};
  x+=dx;y+=dy;
 }
 return{type:'far',dist:32,x,y};
}
function rayTank(map,sx,sy,dir,tanks){
 let m=muzzle(sx,sy,dir),x=m.x,y=m.y,dx=DD[dir][0],dy=DD[dir][1];
 for(let dist=0;dist<32;dist++){
  if(!insideCell(x,y))return{type:'out',dist,x,y};
  for(const t of tanks)if(covers(t,x,y))return{type:'tank',dist,x,y,target:t};
  const c=map[y][x];
  if(c===2)return{type:'steel',dist,x,y};
  if(c===1)return{type:'brick',dist,x,y};
  x+=dx;y+=dy;
 }
 return{type:'far',dist:32,x,y};
}
function laneRelations(map,me,foe){
 const out={us:false,foe:false,clearUs:false,clearFoe:false,mutual:false,advantage:false,disadvantage:false,usDir:-1,foeDir:-1};
 const us=correctDirs(me.x,me.y,foe.x,foe.y),fs=correctDirs(foe.x,foe.y,me.x,me.y);
 if(us.length){out.us=true;out.usDir=us[0];for(const d of us)if(scanTarget(map,me.x,me.y,d,foe).type==='target')out.clearUs=true}
 if(fs.length){out.foe=true;out.foeDir=fs[0];for(const d of fs)if(scanTarget(map,foe.x,foe.y,d,me).type==='target')out.clearFoe=true}
 out.mutual=out.clearUs&&out.clearFoe;out.advantage=out.clearUs&&!out.clearFoe;out.disadvantage=out.clearFoe&&!out.clearUs;
 return out;
}
function bulletHitsRect(map,b,px,py,horizon){
 const dx=DD[b.dir][0],dy=DD[b.dir][1],base=3*horizon;
 for(let step=0;step<=3;step++){
  const dist=base+step,x=b.x+dx*dist,y=b.y+dy*dist;
  if(!insideCell(x,y))break;
  if(x>=px&&x<px+2&&y>=py&&y<py+2)return true;
  const c=map[y][x];if(c===1||c===2)break;
 }
 return false;
}
function bulletDanger(map,bullets,x,y){
 let score=0;
 for(const b of bullets)for(let h=0;h<=3;h++)if(bulletHitsRect(map,b,x,y,h)){score+=h===0?10000:h===1?600:h===2?150:40;break}
 return score;
}
function enteredBlocked(x,y,dir,foes){
 let cells;
 if(dir===0)cells=[[x,y-1],[x+1,y-1]];else if(dir===1)cells=[[x+2,y],[x+2,y+1]];else if(dir===2)cells=[[x,y+2],[x+1,y+2]];else cells=[[x-1,y],[x-1,y+1]];
 for(const c of cells)for(const f of foes)if(f.onField!==0&&covers(f,c[0],c[1]))return true;
 return false;
}
function movementResult(map,me,move,foes){
 const out={x:me.x,y:me.y,dir:me.dir,moved:false};
 if(move==='stay')return out;
 const d=MN.indexOf(move);out.dir=d;
 const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
 if(free(map,nx,ny)&&!enteredBlocked(me.x,me.y,d,foes)){out.x=nx;out.y=ny;out.moved=true}
 return out;
}
function bfsField(map,targets){
 const dist=new Array(676).fill(9999),qx=new Array(676),qy=new Array(676);let qs=0,qe=0;
 for(const t of targets){
  if(!free(map,t.x,t.y))continue;const id=t.x+t.y*26;
  if(dist[id]!==0){dist[id]=0;qx[qe]=t.x;qy[qe]=t.y;qe++}
 }
 while(qs<qe){
  const x=qx[qs],y=qy[qs++],nd=dist[x+y*26]+1;
  for(let d=0;d<4;d++){
   const nx=x+DD[d][0],ny=y+DD[d][1];if(nx<0||ny<0||nx>24||ny>24||!free(map,nx,ny))continue;
   const id=nx+ny*26;if(dist[id]>nd){dist[id]=nd;qx[qe]=nx;qy[qe]=ny;qe++}
  }
 }
 return p=>dist[p.x+p.y*26]===undefined?9999:dist[p.x+p.y*26];
}
function grassTouch(map,x,y){for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)if(map[y+dy]&&map[y+dy][x+dx]===4)return true;return false}
function resetMem(state){return{tick:-1,mapId:state.mapId,id:state.self.id,pending:null,shots:[],seen:{},lastMove:'stay'}}
function confirmPending(state){
 if(!MEM.pending)return;
 if(state.tick===MEM.pending.tick+1){
  if(state.self.fireCooldown>0){MEM.shots.push(MEM.pending);if(MEM.shots.length>5)MEM.shots.shift()}
  MEM.pending=null;
 }else if(state.tick>MEM.pending.tick+1)MEM.pending=null;
}
function enemyBullets(state){
 confirmPending(state);const out=[];
 for(const b of state.radar.bullets||[]){
  let own=false;
  for(const s of MEM.shots){
   const age=state.tick-s.tick;if(age<1||age>10||s.dir!==b.dir)continue;
   if(s.x+DD[s.dir][0]*3*age===b.x&&s.y+DD[s.dir][1]*3*age===b.y){own=true;break}
  }
  if(!own)out.push(b);
 }
 for(let i=MEM.shots.length-1;i>=0;i--)if(state.tick-MEM.shots[i].tick>11)MEM.shots.splice(i,1);
 return out;
}
function usefulZone(state){
 const z=state.arena.safeZone;
 if(z.nextShrinkTick!==null&&z.nextShrinkTick-state.tick<=14)return{min:z.nextMin,max:25-z.nextMin};
 return z;
}
function orbitTargets(state){
 const seat='ABCD'.indexOf(state.self.id),phase=Math.floor(state.tick/75);
 const pts=[{x:9,y:9},{x:12,y:8},{x:15,y:9},{x:16,y:12},{x:15,y:15},{x:12,y:16},{x:9,y:15},{x:8,y:12}];
 const p=pts[(seat*2+phase)%pts.length],out=[p];
 for(const q of pts)if(cheb(p,q)<=2)out.push(q);
 return out;
}
function supplyTargets(state){
 const box=state.arena.supply;if(!box)return[];
 const soon=box.available||box.appearTick-state.tick<=10;if(!soon)return[];
 if(box.type==='repair'&&state.self.hp>=state.self.maxHp)return[];
 const out=[];
 for(let dy=-1;dy<=2;dy++)for(let dx=-1;dx<=2;dx++)out.push({x:box.x+dx,y:box.y+dy});
 return out;
}
function chooseFire(state,visible){
 const me=state.self;if(me.fireCooldown!==0||me.respawnTicks>0||me.onField===0)return false;
 const hit=rayTank(state.map,me.x,me.y,me.dir,visible);
 if(hit.type!=='tank')return false;
 const t=hit.target,eta=hit.dist<=3?0:Math.ceil((hit.dist-3)/3);
 if((t.hurtTicks||0)>eta||(t.invincibleTicks||0)>eta)return false;
 const range=me.rapidTicks>0?11:8;
 if(hit.dist>range)return false;
 if(me.invincibleTicks>0&&hit.dist>3)return false;
 return true;
}
function decide(state){
 if(!MEM||state.tick<MEM.tick||MEM.mapId!==state.mapId||MEM.id!==state.self.id)MEM=resetMem(state);
 MEM.tick=state.tick;
 const me=state.self;
 if(!me.onField||me.respawnTicks>0)return{move:'stay',fire:false,intent:'hold'};
 const visible=(state.radar.tanks||[]).slice();
 for(const e of visible)MEM.seen[e.id]={x:e.x,y:e.y,dir:e.dir,tick:state.tick,invincibleTicks:e.invincibleTicks,hurtTicks:e.hurtTicks,hp:e.hp};
 const bullets=enemyBullets(state);
 const zone=usefulZone(state),hardZone=state.arena.safeZone;
 const supply=supplyTargets(state);
 const targets=supply.length?supply:orbitTargets(state);
 const field=bfsField(state.map,targets);
 let best='stay',bestScore=-1e18;
 for(const move of MN.concat(['stay'])){
  const pos=movementResult(state.map,me,move,visible);
  let score=0;
  const od=field(pos);score-=od*(supply.length?18:8);if(od>=9999)score-=350;
  if(!inZone(pos,hardZone))score-=1400;
  if(!inZone(pos,zone))score-=320;
  const centerBias=cheb(pos,{x:12,y:12});
  score-=centerBias*(state.tick<180?2:state.tick<430?5:9);
  score-=bulletDanger(state.map,bullets,pos.x,pos.y);
  let closeCount=0;
  for(const e of visible){
   if(e.invincibleTicks>0&&cheb(pos,e)<=3){score-=90;continue}
   const rel=laneRelations(state.map,pos,e),dist=cheb(pos,e);
   const ts=dist<=7?1:dist<=11?0.42:0.1;
   if(rel.clearFoe)score-=(rel.mutual?100:210)*ts;
   if(rel.clearUs)score+=(rel.mutual?55:165)*ts;
   if(rel.advantage)score+=55*ts;
   if(rel.disadvantage)score-=65*ts;
   if(rel.us&&pos.dir===rel.usDir)score+=(dist<=8?170:72)*ts;
   if(rel.foe&&e.dir===rel.foeDir&&rel.clearFoe)score-=690*ts;
   if(dist<=1)score-=120;else if(dist===2)score-=35;else if(dist<=5)score+=me.hp===1?5:22;
   if(dist<=5)closeCount++;
  }
  if(closeCount>1)score-=(closeCount-1)*85;
  if(grassTouch(state.map,pos.x,pos.y))score+=15;
  let open=0;for(let d=0;d<4;d++)if(free(state.map,pos.x+DD[d][0],pos.y+DD[d][1]))open++;
  score+=open*5;
  if(move==='stay')score-=4;
  if(move===MEM.lastMove)score+=1.5;
  score+=((state.random+pos.x*17+pos.y*31+move.length*13)&7)*0.01;
  if(score>bestScore){bestScore=score;best=move}
 }
 const fire=chooseFire(state,visible);
 if(fire){const m=muzzle(me.x,me.y,me.dir);MEM.pending={tick:state.tick,x:m.x,y:m.y,dir:me.dir}}
 MEM.lastMove=best;
 let intent='advance';
 if(supply.length)intent='resupply';else if(!inZone(movementResult(state.map,me,best,visible),hardZone))intent='retreat';else if(visible.length)intent='pursue';
 return{move:best,fire,intent};
}
