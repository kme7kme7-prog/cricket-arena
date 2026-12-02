// swe2-1-max duel v9: protected-respawn discipline with long-lane suppression.
const DD=[[0,-1],[1,0],[0,1],[-1,0]];
const MN=['up','right','down','left'];
const GRID=26;
let MEM=null;

function abs(v){return v<0?-v:v;}
function cheb(ax,ay,bx,by){const dx=abs(ax-bx),dy=abs(ay-by);return dx>dy?dx:dy;}
function dirName(d){return MN[d]||'stay';}
function key(x,y){return x+','+y;}
function insideCell(x,y){return x>=0&&y>=0&&x<GRID&&y<GRID;}
function terrainOpen(c){return c===0||c===4;}
function free(map,x,y){
  if(x<0||y<0||x>24||y>24)return false;
  for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
    const c=map[y+dy]&&map[y+dy][x+dx];
    if(!terrainOpen(c))return false;
  }
  return true;
}
function overlaps(ax,ay,bx,by){return ax<bx+2&&ax+2>bx&&ay<by+2&&ay+2>by;}
function enteredBlockedByTank(x,y,dir,foe){
  if(!foe)return false;
  let cells;
  if(dir===0)cells=[[x,y-1],[x+1,y-1]];
  else if(dir===1)cells=[[x+2,y],[x+2,y+1]];
  else if(dir===2)cells=[[x,y+2],[x+1,y+2]];
  else cells=[[x-1,y],[x-1,y+1]];
  for(const c of cells){
    if(c[0]>=foe.x&&c[0]<foe.x+2&&c[1]>=foe.y&&c[1]<foe.y+2)return true;
  }
  return false;
}
function movementResult(map,me,move,foe){
  const out={x:me.x,y:me.y,dir:me.dir,moved:false};
  if(move==='stay')return out;
  const d=MN.indexOf(move);
  out.dir=d;
  const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
  if(free(map,nx,ny)&&!enteredBlockedByTank(me.x,me.y,d,foe)){
    out.x=nx;out.y=ny;out.moved=true;
  }
  return out;
}
function muzzle(x,y,dir){
  if(dir===0)return{x:x,y:y-1};
  if(dir===1)return{x:x+2,y:y};
  if(dir===2)return{x:x,y:y+2};
  return{x:x-1,y:y};
}
function targetHitCell(tx,ty,x,y){return x>=tx&&x<tx+2&&y>=ty&&y<ty+2;}
function scanShot(map,sx,sy,dir,target){
  const m=muzzle(sx,sy,dir);
  let x=m.x,y=m.y;
  const dx=DD[dir][0],dy=DD[dir][1];
  for(let dist=0;dist<32;dist++){
    if(!insideCell(x,y))return{type:'out',dist,x,y};
    if(target&&targetHitCell(target.x,target.y,x,y))return{type:'target',dist,x,y};
    const c=map[y][x];
    if(c===2)return{type:'steel',dist,x,y};
    if(c===1)return{type:'brick',dist,x,y};
    if(c===5)return{type:'base',dist,x,y};
    x+=dx;y+=dy;
  }
  return{type:'far',dist:32,x,y};
}
function correctDirForShot(sx,sy,tx,ty){
  const vertical=sx-tx===0||sx-tx===1;
  const horizontal=sy-ty===0||sy-ty===1;
  const out=[];
  if(vertical&&ty<sy)out.push(0);
  if(vertical&&ty>sy)out.push(2);
  if(horizontal&&tx>sx)out.push(1);
  if(horizontal&&tx<sx)out.push(3);
  return out;
}
function canShootTarget(map,sx,sy,dir,tx,ty){
  const dirs=correctDirForShot(sx,sy,tx,ty);
  if(dirs.indexOf(dir)<0)return{ok:false};
  const r=scanShot(map,sx,sy,dir,{x:tx,y:ty});
  return{ok:r.type==='target',dist:r.dist,first:r};
}
function laneRelations(map,me,foe){
  const out={us:false,foe:false,mutual:false,advantage:false,disadvantage:false,usDir:-1,foeDir:-1,clearUs:false,clearFoe:false};
  const udirs=correctDirForShot(me.x,me.y,foe.x,foe.y);
  const fdirs=correctDirForShot(foe.x,foe.y,me.x,me.y);
  if(udirs.length){
    out.us=true;out.usDir=udirs[0];
    for(const d of udirs)if(scanShot(map,me.x,me.y,d,foe).type==='target')out.clearUs=true;
  }
  if(fdirs.length){
    out.foe=true;out.foeDir=fdirs[0];
    for(const d of fdirs)if(scanShot(map,foe.x,foe.y,d,me).type==='target')out.clearFoe=true;
  }
  out.mutual=out.clearUs&&out.clearFoe;
  out.advantage=out.clearUs&&!out.clearFoe;
  out.disadvantage=out.clearFoe&&!out.clearUs;
  return out;
}
function bulletHitsRect(map,b,px,py,horizon){
  const dx=DD[b.dir][0],dy=DD[b.dir][1];
  const base=3*horizon;
  for(let step=0;step<=3;step++){
    const dist=base+step;
    const x=b.x+dx*dist,y=b.y+dy*dist;
    if(!insideCell(x,y))break;
    if(x>=px&&x<px+2&&y>=py&&y<py+2)return true;
    const c=map[y][x];
    if(c===1||c===2||c===5)break;
  }
  return false;
}
function bulletDanger(map,bullets,x,y){
  let score=0,soon=false,horizon=99;
  for(const b of bullets){
    for(let h=0;h<=3;h++){
      if(bulletHitsRect(map,b,x,y,h)){
        if(h<horizon)horizon=h;
        if(h===0){score+=10000;soon=true;}
        else if(h===1)score+=550;
        else if(h===2)score+=130;
        else score+=35;
        break;
      }
    }
  }
  return{score,soon,horizon};
}
function passableTargetsAround(cx,cy,radius){
  const out=[];
  for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++){
    if(abs(dx)>abs(dy)?abs(dx)>radius:abs(dy)>radius)continue;
    const x=cx+dx,y=cy+dy;
    if(x>=0&&y>=0&&x<=24&&y<=24&&(dx||dy))out.push({x,y});
  }
  return out;
}
function bfsField(map,targets){
  const dist=new Array(GRID*GRID).fill(9999);
  const qx=new Array(GRID*GRID),qy=new Array(GRID*GRID);
  let qs=0,qe=0;
  for(const t of targets){
    if(t.x<0||t.y<0||t.x>24||t.y>24||!free(map,t.x,t.y))continue;
    const id=t.x+t.y*GRID;
    if(dist[id]===0)continue;
    dist[id]=0;qx[qe]=t.x;qy[qe]=t.y;qe++;
  }
  while(qs<qe){
    const x=qx[qs],y=qy[qs];qs++;
    const base=dist[x+y*GRID]+1;
    for(let d=0;d<4;d++){
      const nx=x+DD[d][0],ny=y+DD[d][1];
      if(nx<0||ny<0||nx>24||ny>24||!free(map,nx,ny))continue;
      const id=nx+ny*GRID;
      if(dist[id]<=base)continue;
      dist[id]=base;qx[qe]=nx;qy[qe]=ny;qe++;
    }
  }
  return x=> {
    if(x.x===undefined)return 9999;
    return dist[x.x+x.y*GRID]===undefined?9999:dist[x.x+x.y*GRID];
  };
}
function siegeSpots(enemyBase){
  if(enemyBase.y<13)return[{x:13,y:2},{x:12,y:2},{x:13,y:3},{x:12,y:3}];
  return[{x:13,y:22},{x:12,y:22},{x:13,y:21},{x:12,y:21}];
}
function pocketSpots(base){
  if(base.y<13)return[{x:12,y:2},{x:13,y:2},{x:12,y:3},{x:13,y:3}];
  return[{x:12,y:22},{x:13,y:22},{x:12,y:21},{x:13,y:21}];
}
function grassTouch(map,x,y){
  for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)if(map[y+dy]&&map[y+dy][x+dx]===4)return true;
  return false;
}
function travelTick(dist){return dist<=3?0:Math.ceil((dist-3)/3);}
function initialEnemySpawn(base){
  return base.y>13?{x:12,y:2,dir:2}:{x:12,y:22,dir:0};
}
function resetMemory(state){
  const sp=initialEnemySpawn(state.base);
  return{tick:-1,mapId:state.mapId,side:state.base.y>13?'A':'B',lastSeen:{x:sp.x,y:sp.y,dir:sp.dir,tick:0,invincibleTicks:0,guessed:true},
    pending:null,shots:[],seenBulletKeys:{},lastMove:'stay',lastEnemyLives:state.enemy.lives,lastBaseHp:state.base.hp,holdMove:null,holdTicks:0};
}
function confirmPending(state){
  if(!MEM.pending)return;
  if(state.tick===MEM.pending.tick+1){
    if(state.self.fireCooldown>0){
      MEM.shots.push(MEM.pending);
      if(MEM.shots.length>4)MEM.shots.shift();
    }
    MEM.pending=null;
  }else if(state.tick>MEM.pending.tick+1)MEM.pending=null;
}
function collectBullets(state){
  confirmPending(state);
  const seen={},out=[];
  const add=list=>{
    for(const b of list||[]){
      const k=b.x+','+b.y+','+b.dir;
      if(seen[k])continue;
      seen[k]=1;out.push(b);
    }
  };
  add(state.radar&&state.radar.bullets);
  add(state.baseRadar&&state.baseRadar.bullets);
  const mine=[];
  for(const b of out){
    let own=false;
    for(const s of MEM.shots){
      const age=state.tick-s.tick;
      if(age<1||age>10||s.dir!==b.dir)continue;
      const ex=s.x+DD[s.dir][0]*3*age;
      const ey=s.y+DD[s.dir][1]*3*age;
      if(ex===b.x&&ey===b.y){own=true;break;}
    }
    if(!own)mine.push(b);
  }
  for(const s of MEM.shots)if(state.tick-s.tick>11)MEM.shots.splice(MEM.shots.indexOf(s),1);
  return mine;
}
function chooseFire(state,foe,enemyBullets,mode){
  const me=state.self;
  if(me.respawnTicks>0||me.fireCooldown!==0)return false;
  const ex=state.enemyBase;
  const baseShot=canShootTarget(state.map,me.x,me.y,me.dir,ex.x,ex.y);
  if(baseShot.ok){
    const eta=travelTick(baseShot.dist);
    if(ex.shieldTicks<=eta+1)return true;
  }
  if(foe&&!foe.invincibleTicks){
    const shot=canShootTarget(state.map,me.x,me.y,me.dir,foe.x,foe.y);
    if(shot.ok){
      if(me.invincibleTicks>0&&shot.dist>3&&mode!=='defend')return false;
      return true;
    }
  }
  // Suppress unexplored entry lanes while closing on the hostile base. In duel
  // fire does not reveal the shooter, and a lane bullet can force a hidden guard
  // to move or collide with counter-fire.
  if(!foe&&me.invincibleTicks===0&&state.enemy.respawnTicks<=0&&mode!=='defend'){
    const toward=(me.dir===0&&ex.y<me.y)||(me.dir===2&&ex.y>me.y)||(me.dir===1&&ex.x>me.x)||(me.dir===3&&ex.x<me.x);
    const near=cheb(me.x,me.y,ex.x,ex.y)<=12;
    const first=scanShot(state.map,me.x,me.y,me.dir,null);
    if(toward&&near&&first.dist>=6&&first.type!=='steel'&&first.type!=='base')return true;
  }
  // In a siege, clear destructible bricks exactly on the lane toward the hostile base.
  if(mode==='siege'){
    const first=scanShot(state.map,me.x,me.y,me.dir,null);
    if(first.type==='brick'&&first.dist<=6){
      const toward=correctDirForShot(me.x,me.y,ex.x,ex.y).indexOf(me.dir)>=0;
      if(toward)return true;
    }
  }
  return false;
}
function updateSeen(state){
  const contact=(state.radar&&state.radar.tanks&&state.radar.tanks[0])||(state.baseRadar&&state.baseRadar.tanks&&state.baseRadar.tanks[0])||null;
  if(contact){
    MEM.lastSeen={x:contact.x,y:contact.y,dir:contact.dir,tick:state.tick,invincibleTicks:contact.invincibleTicks||0,guessed:false};
  }else if(state.enemy.respawnTicks>0){
    const sp=initialEnemySpawn(state.base);
    MEM.lastSeen={x:sp.x,y:sp.y,dir:sp.dir,tick:state.tick,invincibleTicks:0,guessed:true};
  }
  return contact;
}
function decide(state){
  if(!MEM||state.tick<MEM.tick||state.mapId!==MEM.mapId||MEM.side!==(state.base.y>13?'A':'B'))MEM=resetMemory(state);
  MEM.tick=state.tick;
  const me=state.self;
  if(me.respawnTicks>0)return{move:'stay',fire:false,intent:'hold'};
  const contact=updateSeen(state);
  const enemyBullets=collectBullets(state);
  const nowFoe=contact?{x:contact.x,y:contact.y,dir:contact.dir,invincibleTicks:contact.invincibleTicks||0}:null;
  const seen=MEM.lastSeen;
  const seenAge=state.tick-(seen?seen.tick:-999);
  const estimated=nowFoe||(seen&&seenAge<28?seen:null);
  const enemyActive=state.enemy.respawnTicks<=0;
  const ownBase=state.base,enemyBase=state.enemyBase;
  const foeNearBase=estimated?cheb(estimated.x,estimated.y,ownBase.x,ownBase.y)<=8:false;
  const ownHalf=estimated?(ownBase.y>13?estimated.y>13:estimated.y<13):false;
  let mode='siege';
  if(enemyActive&&((state.base.alert&&(nowFoe||seenAge<12))||(foeNearBase&&ownHalf)||(ownBase.hp<ownBase.maxHp&&ownHalf&&seenAge<25)))mode='defend';
  else if(enemyActive&&nowFoe&&!(nowFoe.invincibleTicks>0))mode='pursue';

  const siege=siegeSpots(enemyBase);
  const defend=pocketSpots(ownBase);
  let hunt=[];
  if(estimated&&enemyActive)hunt=passableTargetsAround(estimated.x,estimated.y,3);
  const siegeDist=bfsField(state.map,siege);
  const defendDist=bfsField(state.map,defend);
  const huntDist=hunt.length?bfsField(state.map,hunt):null;
  const knownFoe=estimated&&enemyActive?estimated:null;
  const actions=['up','right','down','left','stay'];
  let best=null,bestScore=-1e18;
  for(const move of actions){
    const pos=movementResult(state.map,me,move,nowFoe);
    let score=0;
    const sd=siegeDist(pos),dd=defendDist(pos),hd=huntDist?huntDist(pos):9999;
    if(mode==='defend'){
      score-=dd*13;
      if(huntDist)score-=hd*(nowFoe?18:5);
      score-=sd*1.5;
    }else if(mode==='pursue'){
      score-=hd*15;
      score-=sd*7;
    }else{
      score-=sd*16;
      if(huntDist&&state.enemy.respawnTicks<=0)score-=hd*(nowFoe&&!(nowFoe.invincibleTicks>0)?7:1);
    }
    if(sd>=9999)score-=450;
    if(mode==='defend'&&dd>=9999)score-=250;
    const danger=bulletDanger(state.map,enemyBullets,pos.x,pos.y);
    score-=danger.score;
    if(knownFoe){
      const rel=laneRelations(state.map,pos,knownFoe);
      const distance=cheb(pos.x,pos.y,knownFoe.x,knownFoe.y);
      const ready=true;
      if(rel.clearFoe)score-=rel.mutual?85:190;
      if(rel.clearUs)score+=rel.mutual?45:155;
      if(rel.clearUs&&!rel.clearFoe)score+=55;
      if(rel.clearFoe&&!rel.clearUs)score-=60;
      if(rel.us&&pos.dir===rel.usDir)score+=68;
      if(rel.foe&&knownFoe.dir===rel.foeDir&&rel.clearFoe)score-=680;
      if(distance<=1)score-=70;
      else if(distance<=3)score+=22;
      else if(distance<=6)score+=8;
      if(distance>6)score-=(distance-6)*2;
      if(knownFoe.invincibleTicks>0)score-=Math.max(0,4-distance)*18;
    }
    const baseDirs=correctDirForShot(pos.x,pos.y,enemyBase.x,enemyBase.y);
    if(baseDirs.indexOf(pos.dir)>=0){
      const baseClear=scanShot(state.map,pos.x,pos.y,pos.dir,enemyBase).type==='target';
      if(baseClear)score+=sd<=2?320:72;
      else if(sd<=4)score+=42;
    }else if(sd===0)score-=180;
    if(grassTouch(state.map,pos.x,pos.y))score+=10;
    if(move==='stay')score-=2;
    if(move===MEM.lastMove)score+=1.5;
    // deterministic tiny tie break, stable per tick and square
    score+=((state.random+pos.x*17+pos.y*31+move.length*13)&7)*0.01;
    if(score>bestScore){bestScore=score;best=move;}
  }
  const finalPos=movementResult(state.map,me,best,nowFoe);
  const finalSiegeDist=siegeDist(finalPos);
  const currentSiegeDist=siegeDist({x:me.x,y:me.y});
  if(mode==='siege'&&currentSiegeDist<=1){
    const need=correctDirForShot(me.x,me.y,enemyBase.x,enemyBase.y);
    let face=-1;
    for(const d of need)if(scanShot(state.map,me.x,me.y,d,enemyBase).type==='target')face=d;
    if(face<0&&need.length)face=need[0];
    if(face>=0&&me.dir!==face)best=dirName(face);
  }
  const fire=chooseFire(state,nowFoe,enemyBullets,mode);
  if(fire){
    const m=muzzle(me.x,me.y,me.dir);
    MEM.pending={tick:state.tick,x:m.x,y:m.y,dir:me.dir};
  }
  MEM.lastMove=best;
  let intent='advance';
  if(mode==='defend')intent='defend';
  else if(mode==='pursue')intent='pursue';
  else if(finalSiegeDist<=1)intent='siege';
  return{move:best,fire,intent};
}
