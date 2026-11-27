// provenance: reference/tank-workspace-v2.6/engine/src/bots/brawl-practice-rookie.js
// Basic practice opponent: rookie.
const ROLE='rookie';

const D=[[0,-1],[1,0],[0,1],[-1,0]],M=['up','right','down','left'];
const covers=(t,x,y)=>x>=t.x&&x<t.x+2&&y>=t.y&&y<t.y+2;
const overlap=(a,b)=>a.x<b.x+2&&a.x+2>b.x&&a.y<b.y+2&&a.y+2>b.y;
const distance=(a,b)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
const inZone=(p,z)=>p.x>=z.min&&p.y>=z.min&&p.x+1<=z.max&&p.y+1<=z.max;
function free(s,x,y){
 if(x<0||y<0||x>24||y>24)return false;
 if(![s.map[y][x],s.map[y][x+1],s.map[y+1][x],s.map[y+1][x+1]].every(t=>t===0||t===4))return false;
 return !s.radar.tanks.some(t=>overlap({x,y},t));
}
function ray(s,t,d,target){
 let x=t.x+(d===1?2:d===3?-1:0),y=t.y+(d===2?2:d===0?-1:0);
 for(let n=0;n<26;n++,x+=D[d][0],y+=D[d][1]){
  if(x<0||y<0||x>25||y>25||s.map[y][x]===1||s.map[y][x]===2)return false;
  if(covers(target,x,y))return true;
  if(s.radar.tanks.some(e=>e.id!==target.id&&covers(e,x,y)))return false;
 }
 return false;
}
function walk(s,goal,zone){
 const t=s.self,start=t.y*25+t.x,seen=new Uint8Array(625),queue=[start],first=new Int8Array(625);
 seen[start]=1;first.fill(-1);let best=start,cost=Infinity;
 const seat='ABCD'.indexOf(t.id),directions=[0,1,2,3].map(d=>(d+seat)%4);
 const initiallyInside=inZone(t,zone);
 for(let i=0;i<queue.length;i++){
  const k=queue[i],x=k%25,y=Math.floor(k/25),p={x,y};
  if(inZone(p,zone)){
   const c=distance(p,goal);
   if(c<cost){cost=c;best=k;if(c===0)break;}
  }
  for(const d of directions){const nx=x+D[d][0],ny=y+D[d][1],n=ny*25+nx;
   if(!free(s,nx,ny)||seen[n]||(initiallyInside&&!inZone({x:nx,y:ny},zone)))continue;
   seen[n]=1;first[n]=k===start?d:first[k];queue.push(n);
  }
 }
 return first[best];
}
function aimGoal(s,target){
 let best=null;
 for(const d of [0,1,2,3]){
  const p={x:target.x-D[d][0]*4,y:target.y-D[d][1]*4};
  if(free(s,p.x,p.y)&&ray(s,p,d,target)){
   const cost=distance(s.self,p);if(!best||cost<best.cost)best={...p,cost};
  }
 }
 return best||target;
}
function decide(s){
 const me=s.self,seat='ABCD'.indexOf(me.id),anchor=[{x:10,y:14},{x:10,y:10},{x:14,y:10},{x:14,y:14}][seat];
 const pace=ROLE==='rookie'?3:2,shotInterval=ROLE==='rookie'?15:ROLE==='patrol'?12:10;
 if(s.tick%pace!==seat%pace)return {move:'stay',fire:false,intent:'hold'};
 const enemies=s.radar.tanks.toSorted((a,b)=>distance(me,a)-distance(me,b)),target=enemies[0];
 const z=s.arena.safeZone,next=z.nextShrinkTick!==null&&z.nextShrinkTick-s.tick<=8;
 const zone=next?{min:z.nextMin,max:25-z.nextMin}:z;
 let goal=anchor,intent='advance';
 if(ROLE==='patrol'){
  const points=[{x:8,y:8},{x:16,y:8},{x:16,y:16},{x:8,y:16}];
  goal=points[(Math.floor(s.tick/50)+seat)%4];
 }
 if(target){goal=aimGoal(s,target);intent='pursue';}
 if(ROLE==='guard'){
  goal=anchor;intent='hold';
  if(target&&!ray(s,me,me.dir,target)){goal=aimGoal(s,target);intent='advance';}
  const box=s.arena.supply;
  if(me.hp===1&&box?.available&&box.type==='repair'&&distance(me,box)<=6){goal=box;intent='resupply';}
 }
 if(!inZone(me,zone)){goal=anchor;intent='retreat';}
 goal={x:Math.max(zone.min,Math.min(zone.max-1,goal.x)),y:Math.max(zone.min,Math.min(zone.max-1,goal.y))};
 let move=walk(s,goal,zone);
 const shootable=enemies.find(e=>!e.invincibleTicks&&ray(s,me,me.dir,e));
 const fire=me.fireCooldown===0&&!!shootable&&s.tick%shotInterval===seat%shotInterval;
 if(shootable&&inZone(me,zone)){move=-1;intent='hold';}
 else if(target&&inZone(me,zone)){
  const aim=[0,1,2,3].find(d=>ray(s,me,d,target));
  if(aim!==undefined){move=aim;intent='advance';}
 }
 if(ROLE==='guard'){
  const danger=s.radar.bullets.find(b=>{
   let x=b.x,y=b.y;for(let n=0;n<=3;n++,x+=D[b.dir][0],y+=D[b.dir][1])if(covers(me,x,y))return true;
   return false;
  });
  if(danger){const dodge=[(danger.dir+1)%4,(danger.dir+3)%4].find(d=>{
   const p={x:me.x+D[d][0],y:me.y+D[d][1]};return free(s,p.x,p.y)&&inZone(p,zone);
  });if(dodge!==undefined){move=dodge;intent='retreat';}}
 }
 // An aiming step must not deliberately take a full vehicle outside the zone.
 if(move>=0&&inZone(me,zone)&&!inZone({x:me.x+D[move][0],y:me.y+D[move][1]},zone))move=walk(s,goal,zone);
 return {move:move<0?'stay':M[move],fire,intent};
}
