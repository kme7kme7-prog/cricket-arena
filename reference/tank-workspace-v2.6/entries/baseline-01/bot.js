const L_DIRS=[{x:0,y:-1},{x:1,y:0},{x:0,y:1},{x:-1,y:0}];
const L_MOVES=['up','right','down','left','stay'];
const L_MDIR=[0,1,2,3,-1];
let L_MEM={tick:-99,life:0,target:'',seen:{},last:{x:-1,y:-1},stuck:0};

function decide(state){
  try{return l_decide(state);}catch(_e){return {move:'stay',fire:false,intent:'hold'};}
}
function l_decide(s){
  const t=s.self, tick=s.tick, map=s.map, z=s.arena.safeZone;
  if(tick===0||t.lives>L_MEM.life||tick-L_MEM.tick>45){L_MEM={tick:-99,life:t.lives,target:'',seen:{},last:{x:-1,y:-1},stuck:0};}
  if(L_MEM.last.x===t.x&&L_MEM.last.y===t.y&&t.onField)L_MEM.stuck++;else L_MEM.stuck=0;
  L_MEM.last={x:t.x,y:t.y};L_MEM.life=t.lives;L_MEM.tick=tick;
  const enemies=(s.radar.tanks||[]).filter(e=>e.id!==t.id&&e.x>=0);
  for(const e of enemies){
    const old=L_MEM.seen[e.id],dt=old?tick-old.tick:99,dx=old?e.x-old.x:0,dy=old?e.y-old.y:0;
    const moving=dt>0&&dt<=3&&Math.abs(dx)+Math.abs(dy)<=dt&&(dx!==0||dy!==0);
    L_MEM.seen[e.id]={x:e.x,y:e.y,dir:e.dir,hp:e.hp,tick,vx:moving?Math.sign(dx):0,vy:moving?Math.sign(dy):0};
  }
  if(!t.onField)return {move:'stay',fire:false,intent:'hold'};
  const safe=(x,y,zone=z)=>x>=zone.min&&y>=zone.min&&x+1<=zone.max&&y+1<=zone.max;
  const free=(x,y)=>x>=0&&y>=0&&x<25&&y<25&&safe(x,y)&&[map[y][x],map[y][x+1],map[y+1][x],map[y+1][x+1]].every(v=>v===0||v===4);
  const overlap=(x,y,e)=>x<e.x+2&&x+2>e.x&&y<e.y+2&&y+2>e.y;
  const clearRay=(x,y,d,target)=>{
    const v=L_DIRS[d], bx=x+(d===1?2:d===3?-1:0), by=y+(d===2?2:d===0?-1:0);
    for(let k=0;k<4;k++){
      const cx=bx+v.x*k,cy=by+v.y*k;
      if(cx<0||cy<0||cx>=26||cy>=26)return false;
      const cell=map[cy][cx];if(cell===1||cell===2)return false;
      if(target&&overlap(cx,cy,target))return true;
    }
    return false;
  };
  const facing=(x,y,d,e)=> d===0? x>=e.x&&x<=e.x+1&&y>e.y+1 : d===2?x>=e.x&&x<=e.x+1&&y+1<e.y : d===1?y>=e.y&&y<=e.y+1&&x+1<e.x : y>=e.y&&y<=e.y+1&&x>e.x+1;
  const threatAt=(x,y,moveDir)=>{
    let risk=0;
    for(const b of (s.radar.bullets||[])){
      let bx=b.x,by=b.y;const d=L_DIRS[b.dir]||L_DIRS[0];
      for(let k=0;k<=3;k++){
        if(bx>=x&&bx<=x+1&&by>=y&&by<=y+1){risk+=k===0?2.8:2.1;break;}
        bx+=d.x;by+=d.y;
      }
    }
    for(const e of enemies){
      if(e.invincibleTicks>0)continue;
      if(facing(e.x,e.y,e.dir,{x,y})&&clearRay(e.x,e.y,e.dir,{x,y}))risk+=e.rapidTicks>0?1.4:.9;
    }
    const margin=z.min, edge=Math.min(x-margin,y-margin,z.max-(x+1),z.max-(y+1));
    if(edge<0)risk+=4+(tick%10===0?3:0);else if(z.nextShrinkTick!==null&&z.nextShrinkTick-tick<20&&edge<z.nextMin-margin)risk+=.35;
    return risk;
  };
  const meRow=(s.scoreboard||[]).find(q=>q.id===t.id)||{lives:t.lives,points:0,kills:0};
  const leading=!(s.scoreboard||[]).some(q=>{
    if(q.id===t.id||q.status==='error'||q.status==='timeout'||q.lives<=0)return false;
    if(q.points!==meRow.points)return q.points>meRow.points;
    if(q.kills!==meRow.kills)return q.kills>meRow.kills;
    if(q.lives!==meRow.lives)return q.lives>meRow.lives;
    const seen=(s.radar.tanks||[]).find(e=>e.id===q.id);
    return !seen||seen.hp>=t.hp;
  });
  const terminalHide=tick>=475&&leading;
  const targetCost=e=>{
    const sc=(s.scoreboard||[]).find(q=>q.id===e.id),leader=Math.max(0,...(s.scoreboard||[]).map(q=>q.points));
    const priority=(e.hp===1?2.2:0)+(sc&&sc.points>=leader-1?1.2:0)+(e.rapidTicks>0?.5:0)-(e.invincibleTicks>0?6:0);
    return Math.max(Math.abs(t.x-e.x),Math.abs(t.y-e.y))-priority;
  };
  const bestTarget=enemies.slice().sort((a,b)=>targetCost(a)-targetCost(b))[0]||null;
  const heldTarget=enemies.find(e=>e.id===L_MEM.target);
  let target=heldTarget&&bestTarget&&targetCost(heldTarget)<=targetCost(bestTarget)+2.4?heldTarget:bestTarget;
  if(terminalHide)target=null;
  if(target)L_MEM.target=target.id;
  else if(!terminalHide&&L_MEM.target&&L_MEM.seen[L_MEM.target]&&tick-L_MEM.seen[L_MEM.target].tick<=7){
    const m=L_MEM.seen[L_MEM.target],sc=(s.opponents||[]).find(q=>q.id===L_MEM.target);
    if((!sc||sc.respawnTicks===0&&sc.lives>0)&&Math.max(Math.abs(t.x-m.x),Math.abs(t.y-m.y))<=8)
      target={id:L_MEM.target,x:m.x,y:m.y,dir:m.dir,hp:m.hp,invincibleTicks:0,ghost:true};
  }
  let aimTarget=target;
  if(target){const m=L_MEM.seen[target.id],steps=m?Math.min(2,Math.max(1,tick-m.tick+1)):0;
    if(m&&(m.vx||m.vy))aimTarget={...target,x:Math.max(0,Math.min(24,target.x+m.vx*steps)),y:Math.max(0,Math.min(24,target.y+m.vy*steps))};
  }
  // Build a 2x2-cell BFS once per decision; other live tanks are treated as temporary blocks.
  const occupied=enemies;
  const idx=(x,y)=>y*25+x, dist=new Int16Array(625);dist.fill(-1);const first=new Int8Array(625);first.fill(-1);
  const qx=new Int8Array(625),qy=new Int8Array(625);let head=0,tail=0;
  dist[idx(t.x,t.y)]=0;qx[tail]=t.x;qy[tail++]=t.y;
  while(head<tail){const x=qx[head],y=qy[head++],di=dist[idx(x,y)];for(let d=0;d<4;d++){
    const nx=x+L_DIRS[d].x,ny=y+L_DIRS[d].y,ii=idx(nx,ny);if(nx<0||ny<0||nx>=25||ny>=25||dist[ii]>=0||!free(nx,ny))continue;
    if(occupied.some(e=>overlap(nx,ny,e)))continue;dist[ii]=di+1;first[ii]=di===0?d:first[idx(x,y)];qx[tail]=nx;qy[tail++]=ny;
  }}
  let goal=null,goalDir=-1,intent='advance',best=1e9;
  const shrinkSoon=z.nextShrinkTick!==null&&z.nextShrinkTick-tick<=40;
  const nextSafe=(x,y)=>!shrinkSoon||safe(x,y,{min:z.nextMin,max:25-z.nextMin});
  if(target&&!target.ghost){
    intent='pursue';
    for(let y=z.min;y<z.max;y++)for(let x=z.min;x<z.max;x++)if(free(x,y)&&nextSafe(x,y)&&!occupied.some(e=>overlap(x,y,e))&&dist[idx(x,y)]>=0){
      for(let d=0;d<4;d++)if(facing(x,y,d,aimTarget)&&clearRay(x,y,d,aimTarget)){
        const turns=d===t.dir?0:1, cost=dist[idx(x,y)]+turns*1.25+threatAt(x,y,-1)*.28;
        if(cost<best){best=cost;goal={x,y};goalDir=d;}
      }
    }
  }
  if(!goal&&s.arena.supply&&s.arena.supply.available&&tick<s.arena.supply.expireTick&&
     (s.arena.supply.type!=='repair'||t.hp<t.maxHp)){
    const b=s.arena.supply;best=1e9;intent='resupply';
    for(let y=z.min;y<z.max;y++)for(let x=z.min;x<z.max;x++)if(free(x,y)&&dist[idx(x,y)]>=0){
      const md=Math.max(Math.abs(x-b.x),Math.abs(y-b.y));const c=dist[idx(x,y)]+md*.8+threatAt(x,y,-1)*2+(shrinkSoon&&!nextSafe(x,y)?20:0);
      if(md<=1&&c<best){best=c;goal={x,y};goalDir=-1;}
    }
  }
  if(!goal){
    // Choose a global staging waypoint; current-relative scoring created a local
    // minimum around the spawn and left the bot outside the next ring.
    best=1e9;intent=target?'pursue':'hold';
    const margin=shrinkSoon?z.nextMin:z.min,far=25-margin,cx=(margin+far-1)/2,cy=cx;
    for(let y=z.min;y<z.max;y++)for(let x=z.min;x<z.max;x++)if(free(x,y)&&nextSafe(x,y)&&dist[idx(x,y)]>=0){
      let grass=0;for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)if(map[y+dy][x+dx]===4)grass++;
      const center=Math.abs(x-cx)+Math.abs(y-cy);
      let separation=0;if(terminalHide&&enemies.length){separation=Math.min(...enemies.map(e=>Math.max(Math.abs(x-e.x),Math.abs(y-e.y))));}
      const grassCover=tick<500&&grass?-.20:0;
      const c=center+dist[idx(x,y)]*.08+grassCover-(terminalHide?separation*.16:0);
      if(c<best){best=c;goal={x,y};goalDir=-1;}
    }
  }
  let move='stay';
  if(goal){const d=first[idx(goal.x,goal.y)];if(d>=0)move=L_MOVES[d];else if(goalDir>=0&&goalDir!==t.dir)move=L_MOVES[goalDir];}
  // Re-rank the immediate move against the planned route. A bullet can arrive
  // before the next decision, so one safe sidestep is worth a small detour.
  if(goal){
    let chosen=L_MOVES.indexOf(move),chosenScore=1e9;
    for(let a=0;a<5;a++){
      const d=L_MDIR[a],nx=t.x+(d<0?0:L_DIRS[d].x),ny=t.y+(d<0?0:L_DIRS[d].y);
      if(!free(nx,ny)||occupied.some(e=>overlap(nx,ny,e)))continue;
      const planned=(a===chosen),md=Math.abs(goal.x-nx)+Math.abs(goal.y-ny);
      let score=threatAt(nx,ny,d)*5+(planned?0:1.15)+md*.08;
      if(d>=0&&goalDir>=0&&nx===goal.x&&ny===goal.y&&d!==goalDir)score+=.3;
      if(score<chosenScore){chosenScore=score;chosen=a;}
    }
    if(chosen>=0)move=L_MOVES[chosen];
  }
  if(L_MEM.stuck>=3){let pick=-1,sc=1e9;for(let d=0;d<4;d++){const nx=t.x+L_DIRS[d].x,ny=t.y+L_DIRS[d].y;if(!free(nx,ny)||occupied.some(e=>overlap(nx,ny,e)))continue;const v=threatAt(nx,ny,-1)+(s.random>>>((d*7)%24)&127)*.0001;if(v<sc){sc=v;pick=d;}}if(pick>=0)move=L_MOVES[pick];}
  // Shooting uses the action-start barrel; the movement still relocates immediately afterward.
  let fire=false;
  if(t.fireCooldown===0&&target&&target.invincibleTicks<=0&&
     (clearRay(t.x,t.y,t.dir,target)||aimTarget!==target&&clearRay(t.x,t.y,t.dir,aimTarget)))fire=true;
  if(fire&&t.invincibleTicks>0)intent='flank';
  if(t.hp===1&&enemies.some(e=>facing(e.x,e.y,e.dir,t)&&e.invincibleTicks===0)&&move==='stay'){
    let bs=1e9,bd=-1;for(let d=0;d<5;d++){const nx=t.x+(d<4?L_DIRS[d].x:0),ny=t.y+(d<4?L_DIRS[d].y:0);if(!free(nx,ny)||occupied.some(e=>overlap(nx,ny,e)))continue;const v=threatAt(nx,ny,d<4?d:-1);if(v<bs){bs=v;bd=d;}}if(bd>=0)move=L_MOVES[bd];intent='retreat';
  }
  return {move,fire,intent};
}
