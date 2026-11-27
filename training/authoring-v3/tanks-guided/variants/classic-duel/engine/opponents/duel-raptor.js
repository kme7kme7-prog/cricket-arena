// raptor v4：精确弹列偏移博弈（me.x-foe.x∈{0,1} 才命中；+1 偏移=我打得到对面打不到）+ 路径缓存 + 隐身对策 + 实质回防 + 护盾窗拆家。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let mem = null;

function free(map,x,y){
  return x>=0&&y>=0&&x+1<26&&y+1<26
    &&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)
    &&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);
}
function passable(map,x,y,blocked){
  if(!free(map,x,y))return false;
  if(blocked)for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)
    if(blocked.has((x+dx)+','+(y+dy)))return false;
  return true;
}
function route(map,sx,sy,tx,ty,blocked){
  if(Math.abs(sx-tx)<=1&&Math.abs(sy-ty)<=1)return [];
  const prev=new Map(),seen=new Set([sx+','+sy]),q=[[sx,sy]];
  let goal=null;
  for(let i=0;i<q.length&&i<4000&&!goal;i++){
    const [x,y]=q[i];
    for(let d=0;d<4;d++){
      const nx=x+DD[d][0],ny=y+DD[d][1];
      const k=nx+','+ny;
      if(!passable(map,nx,ny,blocked)||seen.has(k))continue;
      prev.set(k,{x,y,d});
      if(Math.abs(nx-tx)<=1&&Math.abs(ny-ty)<=1){goal=[nx,ny];break;}
      seen.add(k);q.push([nx,ny]);
    }
  }
  if(!goal)return null;
  const cells=[];
  let k=goal[0]+','+goal[1];
  while(prev.has(k)){const p=prev.get(k);cells.unshift([p.x+DD[p.d][0],p.y+DD[p.d][1]]);k=p.x+','+p.y;}
  return cells;
}
function bulletCells(map,b,ticks){
  const cells=[];
  let x=b.x,y=b.y;
  for(let t=0;t<ticks;t++){
    for(let s=0;s<3;s++){
      const nx=x+DD[b.dir][0],ny=y+DD[b.dir][1];
      if(nx<0||ny<0||nx>25||ny>25)return cells;
      const ter=map[ny][nx];
      if(ter===2||ter===1||ter===5)return cells;
      x=nx;y=ny;cells.push(x+','+y);
    }
  }
  return cells;
}
function inDanger(map,me,bullets,ticks){
  for(const b of bullets){
    if(b.x>=me.x&&b.x<=me.x+1&&b.y>=me.y&&b.y<=me.y+1)return true;
    const path=bulletCells(map,b,ticks);
    for(const c of path){
      const [px,py]=c.split(',').map(Number);
      if(px>=me.x&&px<=me.x+1&&py>=me.y&&py<=me.y+1)return true;
    }
  }
  return false;
}
// 弹线障碍：竖直弹列=me.x，水平弹行=me.y。返回 'steel'|'brick'|0。
function laneBlocked(map,me,dist,vert){
  if(vert){
    const x=me.x,y0=Math.min(me.y,dist)+2,y1=Math.max(me.y,dist);
    for(let y=y0;y<y1;y++){const t=map[y]&&map[y][x];if(t===2)return 'steel';}
  }else{
    const y=me.y,x0=Math.min(me.x,dist)+2,x1=Math.max(me.x,dist);
    for(let x=x0;x<x1;x++){const t=map[y]&&map[y][x];if(t===2)return 'steel';}
  }
  return 0;
}
function bricksBetween(map,me,tx,ty){
  let n=0;
  if(Math.abs(tx-me.x)<=1){
    const x=me.x,y0=Math.min(me.y,ty)+2,y1=Math.max(me.y,ty);
    for(let y=y0;y<y1;y++)if(map[y]&&map[y][x]===1)n++;
  }else if(Math.abs(ty-me.y)<=1){
    const y=me.y,x0=Math.min(me.x,tx)+2,x1=Math.max(me.x,tx);
    for(let x=x0;x<x1;x++)if(map[y]&&map[y][x]===1)n++;
  }
  return n;
}
// 竖直弹列 me.x 命中 foe 覆盖列 {foe.x,foe.x+1} → me.x-foe.x ∈ {0,1}。
// 水平弹行 me.y 命中 foe 覆盖行 {foe.y,foe.y+1} → me.y-foe.y ∈ {0,1}。
function canHit(me,foe){
  const ox=me.x-foe.x,oy=me.y-foe.y;
  if((ox===0||ox===1)&&me.y!==foe.y)return {dir:me.y<foe.y?2:0,vert:true};
  if((oy===0||oy===1)&&me.x!==foe.x)return {dir:me.x<foe.x?1:3,vert:false};
  return null;
}
// 对方弹列 foe.x 命中我们 → foe.x-me.x ∈ {0,1}；行同理 foe.y-me.y ∈ {0,1}。
function canHitMe(me,foe){
  const ox=foe.x-me.x,oy=foe.y-me.y;
  if((ox===0||ox===1)&&me.y!==foe.y)return {dir:foe.y<me.y?2:0,vert:true};
  if((oy===0||oy===1)&&me.x!==foe.x)return {dir:foe.x<me.x?1:3,vert:false};
  return null;
}
function facingMe(me,foe){
  const t=canHitMe(me,foe);
  return t?t.dir===foe.dir:false;
}
// 2x2 目标位与敌车体重叠 → 物理进不去（地形可站也不行）。
function overlaps(x,y,t){return x<t.x+2&&x+2>t.x&&y<t.y+2&&y+2>t.y;}
function dirMove(dir){return DIRS[dir];}
function aimDir(me,tx,ty){
  if(Math.abs(tx-me.x)<=1)return ty>me.y?2:0;
  if(Math.abs(ty-me.y)<=1)return tx>me.x?1:3;
  return -1;
}
// 对基地的命中列：基地 2 列 {eb.x,eb.x+1}，弹列 me.x 命中 ↔ me.x∈{eb.x,eb.x+1}（行同理）。
function canHitBase(me,eb){
  const ox=me.x-eb.x,oy=me.y-eb.y;
  if((ox===0||ox===1)&&me.y!==eb.y)return {dir:me.y<eb.y?2:0,vert:true};
  if((oy===0||oy===1)&&me.x!==eb.x)return {dir:me.x<eb.x?1:3,vert:false};
  return null;
}
function steelToBase(map,me,eb){
  if(me.x===eb.x||me.x===eb.x+1){
    const y0=Math.min(me.y,eb.y)+2,y1=Math.max(me.y,eb.y);
    for(let y=y0;y<y1;y++)if(map[y]&&map[y][me.x]===2)return true;
  }else if(me.y===eb.y||me.y===eb.y+1){
    const x0=Math.min(me.x,eb.x)+2,x1=Math.max(me.x,eb.x);
    for(let x=x0;x<x1;x++)if(map[me.y]&&map[me.y][x]===2)return true;
  }
  return false;
}
function siegeTargets(map,eb){
  const out=[];
  const rows=eb.y<13?[2,3,4]:[23,22,21];
  for(const y of rows)for(const x of [12,13])if(free(map,x,y))out.push([x,y]);
  return out;
}
function baseThreat(base,invader){
  if(base.hp<base.maxHp)return true;
  if(!invader)return false;
  const top=base.y<13;
  return top?(invader.y<=9&&invader.x>=4&&invader.x<=21)
            :(invader.y>=16&&invader.x>=4&&invader.x<=21);
}
function follow(map,me,tx,ty){
  const key=tx+','+ty;
  // 疑似格只做软惩罚：带标记的路断或绕太远（>曼哈顿+10）就无视标记重算，防大绕路送基地。
  const calc=()=>{
    let p=route(map,me.x,me.y,tx,ty,mem.blocked);
    if(!p||p.length>Math.abs(tx-me.x)+Math.abs(ty-me.y)+10)p=route(map,me.x,me.y,tx,ty,null);
    return p;
  };
  if(mem.pathGoal!==key||!mem.path){
    mem.path=calc();mem.pathGoal=key;
  }else{
    if(mem.path.length&&me.x===mem.path[0][0]&&me.y===mem.path[0][1])mem.path.shift();
    if(!mem.path.length||!free(map,mem.path[0][0],mem.path[0][1])
       ||Math.abs(mem.path[0][0]-me.x)+Math.abs(mem.path[0][1]-me.y)>1){
      mem.path=calc();
      if(mem.path&&mem.path.length&&me.x===mem.path[0][0]&&me.y===mem.path[0][1])mem.path.shift();
    }
  }
  if(mem.path&&mem.path.length){
    const nx=mem.path[0][0],ny=mem.path[0][1];
    if(nx>me.x)return 1;if(nx<me.x)return 3;if(ny>me.y)return 2;return 0;
  }
  return -1;
}

function decide(state){
  if(!mem||state.tick<mem.tick)mem={tick:-1,blocked:new Map(),lastPos:null,lastMove:'stay',path:null,pathGoal:'',suspect:null,seen:null,trail:[],drift:0};
  mem.tick=state.tick;
  const map=state.map,me=state.self,eb=state.enemyBase,base=state.base;
  const foe=state.radar.tanks[0]||null;
  const invader=(state.baseRadar&&state.baseRadar.tanks[0])||null;
  if(foe)mem.seen={x:foe.x,y:foe.y,dir:foe.dir,t:state.tick};
  else if(invader)mem.seen={x:invader.x,y:invader.y,dir:invader.dir,t:state.tick};
  const threats=(state.radar.bullets||[]).concat(state.baseRadar?state.baseRadar.bullets:[]);

  if(mem.lastPos&&me.x===mem.lastPos.x&&me.y===mem.lastPos.y&&mem.lastMove!=='stay'){
    const d=DIRS.indexOf(mem.lastMove);
    // 目的地 2x2 全部可站却走不动 → 才有隐身敌占据；地形挡路不算疑似。
    const dx0=me.x+DD[d][0],dy0=me.y+DD[d][1];
    if(d>=0&&free(map,dx0,dy0)){
      const cells=d===0?[[me.x,me.y-1],[me.x+1,me.y-1]]
        :d===2?[[me.x,me.y+2],[me.x+1,me.y+2]]
        :d===1?[[me.x+2,me.y],[me.x+2,me.y+1]]
        :[[me.x-1,me.y],[me.x-1,me.y+1]];
      const freeCells=[];
      for(const [cx,cy] of cells){
        if(cx>=0&&cy>=0&&cx<26&&cy<26&&(map[cy][cx]===0||map[cy][cx]===4)){
          mem.blocked.set(cx+','+cy,state.tick+40);
          freeCells.push({x:cx,y:cy});
        }
      }
      if(freeCells.length){
        // 同向反复受阻：换另一个疑似格瞄准（敌 2x2 只占其一）；保留首次时间戳让其到期。
        const same=mem.suspect&&mem.suspect.d===d&&state.tick-mem.suspect.t<=8;
        const cells2=freeCells.length===2?freeCells:freeCells.concat(freeCells);
        mem.suspect={d,t:same?mem.suspect.t:state.tick,cells:cells2,idx:same?(mem.suspect.idx+1)%cells2.length:0};
      }
    }
  }
  mem.lastPos={x:me.x,y:me.y};
  for(const [k,v] of mem.blocked)if(v<state.tick)mem.blocked.delete(k);
  const out=(m,f,i)=>{mem.lastMove=m;return {move:m,fire:f,intent:i};};

  // 0) 复活保护期：能打就白嫖输出；打不到但能被打则抢 +1 反转位或脱离弹线。
  const tgt0=foe||invader;
  if(me.invincibleTicks>0&&tgt0){
    const theirs=canHitMe(me,tgt0),mine=canHit(me,tgt0);
    if(mine&&!tgt0.invincibleTicks&&!laneBlocked(map,me,mine.vert?tgt0.y:tgt0.x,mine.vert))
      return out(me.dir===mine.dir?'stay':dirMove(mine.dir),me.fireCooldown<=0,'pursue');
    if(theirs&&!mine){
      // 走到反转位（对面打不到、我能打）或彻底脱线。
      let bestStep=null,bestScore=-1;
      for(const d of [0,1,2,3]){
        const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
        if(!free(map,nx,ny)||overlaps(nx,ny,tgt0))continue;
        const p={x:nx,y:ny};
        const t2=canHitMe(p,tgt0),m2=canHit(p,tgt0);
        const score=(m2?2:0)-(t2?1:0);
        if(score>bestScore){bestScore=score;bestStep=d;}
      }
      if(bestStep!==null&&bestScore>=0)return out(dirMove(bestStep),false,'flank');
    }
    // 已在反转位：保护将尽（≤3 拍）时主动开火换一发命中。
    if(mine&&!theirs)return out(me.dir===mine.dir?'stay':dirMove(mine.dir),me.fireCooldown<=0&&me.invincibleTicks<=3,'pursue');
  }

  // 1) 闪弹（两拍内会命中我的实弹）。
  if(inDanger(map,me,threats,2)){
    for(let d=0;d<4;d++){
      const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
      if(!free(map,nx,ny)||(foe&&overlaps(nx,ny,foe)))continue;
      if(!inDanger(map,{x:nx,y:ny},threats,2))return out(dirMove(d),false,'retreat');
    }
    if(foe&&me.fireCooldown<=0)return out('stay',true,'pursue');
    return out('stay',false,'retreat');
  }

  // 2) 隐身敌盲射：瞄准当前疑似格（弹列=me.x / 弹行=me.y）。敌人可见时交给 fight()。
  if(mem.suspect&&state.tick-mem.suspect.t<=8&&me.invincibleTicks<=0&&!foe){
    const s=mem.suspect,d=s.d,cell=s.cells[s.idx%s.cells.length];
    const aligned=(d===0||d===2)?(cell.x===me.x):(cell.y===me.y);
    if(aligned){
      if(me.dir===d){
        if(me.fireCooldown<=0){s.idx=(s.idx+1)%s.cells.length;return out('stay',true,'pursue');}
        return out('stay',false,'pursue');
      }
      return out(dirMove(d),false,'pursue');
    }
    // 先把弹列/弹行挪到疑似格（横移 1 格内才试）。
    const need=(d===0||d===2)?cell.x-me.x:cell.y-me.y;
    if(need===1||need===-1){
      const shift=(d===0||d===2)?(need>0?1:3):(need>0?2:0);
      const nx=me.x+DD[shift][0],ny=me.y+DD[shift][1];
      if(free(map,nx,ny))return out(dirMove(shift),false,'flank');
    }
    if(me.dir===d&&me.fireCooldown<=0)return out('stay',true,'pursue');
    return out(dirMove(d),false,'pursue');
  }

  // 3) 交战决策函数（foe 或 invader 通用）。
  const fight=(tgt)=>{
    const inv=tgt.invincibleTicks>0;    // 无敌敌仍会开火：走位照旧，只是不对其开炮
    const mine=inv?null:canHit(me,tgt); // 我能命中（me.x-foe.x∈{0,1} 等）
    const theirs=canHitMe(me,tgt);      // 对面能命中我
    const dist=Math.max(Math.abs(tgt.x-me.x),Math.abs(tgt.y-me.y));
    const inLine=theirs&&theirs.dir===tgt.dir;
    // 一步反转位：竖直对枪 → nx=tgt.x+1；水平 → ny=tgt.y+1（我打得到、对面打不到）。
    const tryReversal=()=>{
      for(const d of [0,1,2,3]){
        const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
        if(!free(map,nx,ny)||overlaps(nx,ny,tgt)||inDanger(map,{x:nx,y:ny},threats,2))continue;
        const after=canHitMe({x:nx,y:ny},tgt);
        if(after&&after.dir===tgt.dir)continue; // 仍在对面弹线
        const rev=theirs.vert?(nx===tgt.x+1):(ny===tgt.y+1);
        if(rev)return d;
      }
      return -1;
    };
    // 3a) 我能命中：对脸先抢反转位（白杀），没有才对射（互相换命比站着挨打好）。
    if(mine&&!laneBlocked(map,me,mine.vert?tgt.y:tgt.x,mine.vert)){
      if(inLine){const r=tryReversal();if(r>=0)return out(dirMove(r),false,'flank');}
      return out(me.dir===mine.dir?'stay':dirMove(mine.dir),me.fireCooldown<=0,'pursue');
    }
    // 3b) 对面能命中我、我打不到：脱离其弹线，顺带抢 +1 反转位。
    if(inLine){
      const r0=tryReversal();if(r0>=0)return out(dirMove(r0),false,'flank');
      for(const d of [0,1,2,3]){
        const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
        if(!free(map,nx,ny)||overlaps(nx,ny,tgt)||inDanger(map,{x:nx,y:ny},threats,2))continue;
        const after=canHitMe({x:nx,y:ny},tgt);
        if(!after||after.dir!==tgt.dir)return out(dirMove(d),false,'flank');
      }
      if(me.fireCooldown<=0&&mine)return out('stay',true,'pursue');
      return out('stay',false,'retreat');
    }
    // 3c) 互不命中：去 +1 反转位（me.x=tgt.x+1 或 me.y=tgt.y+1 → 我打得到对面打不到）。
    const dx=tgt.x-me.x,dy=tgt.y-me.y;
    const revs=[];
    for(const k of [-3,-2,-1,0,1,2,3]){
      revs.push([tgt.x+1,tgt.y+k]);       // 竖射 +1 反转列
      revs.push([tgt.x+k,tgt.y+1]);       // 横射 +1 反转行
    }
    let goal=null,bd=1e9;
    for(const [nx,ny] of revs){
      if(!free(map,nx,ny)||overlaps(nx,ny,tgt))continue;
      if(inDanger(map,{x:nx,y:ny},threats,2))continue;
      const d=Math.abs(nx-me.x)+Math.abs(ny-me.y);
      if(d<bd){bd=d;goal=[nx,ny];}
    }
    // 一步可达的反转位直接踩。
    if(goal&&bd===1){
      const d=goal[0]>me.x?1:goal[0]<me.x?3:goal[1]>me.y?2:0;
      return out(dirMove(d),false,'flank');
    }
    // 不在对面弹线里落点：跟进格若仍在其枪口下就原地悬停（等对面动），别来回喂弹。
    const stepInto=(step)=>{
      if(step<0)return null;
      const nx=me.x+DD[step][0],ny=me.y+DD[step][1];
      const after=canHitMe({x:nx,y:ny},tgt);
      if(after&&after.dir===tgt.dir)return 'hold';
      return step;
    };
    if(goal){
      const s=stepInto(follow(map,me,goal[0],goal[1]));
      if(s==='hold')return out('stay',false,'hold');
      if(s!==null)return out(dirMove(s),false,'pursue');
    }
    const s2=stepInto(follow(map,me,tgt.x,tgt.y));
    if(s2==='hold')return out('stay',false,'hold');
    if(s2!==null)return out(dirMove(s2),false,'pursue');
    const mv=Math.abs(dx)>Math.abs(dy)?(dx>0?1:3):(dy>0?2:0);
    if(passable(map,me.x+DD[mv][0],me.y+DD[mv][1],mem.blocked))return out(dirMove(mv),false,'pursue');
    const alt=Math.abs(dx)>Math.abs(dy)?(dy>0?2:0):(dx>0?1:3);
    if(passable(map,me.x+DD[alt][0],me.y+DD[alt][1],mem.blocked))return out(dirMove(alt),false,'pursue');
    return out('stay',false,'hold');
  };

  // 4) 回防优先于野战；敌人刚消失时按最后目击位置追。
  const defend=baseThreat(base,invader);
  const seenTgt=(!foe&&!invader&&mem.seen&&state.tick-mem.seen.t<=30)?mem.seen:null;
  const tgt=foe||invader||(seenTgt?{x:seenTgt.x,y:seenTgt.y,dir:seenTgt.dir,invincibleTicks:0,ghost:true}:null);
  // 可见入侵者交给 fight() 的反转位逼近；不可见的才硬追（别贴脸堵路空转）。
  if(defend&&invader&&!foe){
    const step=follow(map,me,invader.x,invader.y);
    if(step>=0)return out(dirMove(step),false,'defend');
    const aim=canHit(me,invader);
    if(aim)return out(me.dir===aim.dir?'stay':dirMove(aim.dir),me.fireCooldown<=0,'defend');
  }
  if(tgt){const r=fight(tgt);if(r)return r;}

  // 4b) 有入侵迹象且敌不可见：回撤本家前院带卡位（基地雷达只有 5 格，等报警再动身必晚）。
  //    迹象 = 基地已受损，或敌最后目击点在我方半场；迹象消失 60 拍后复位。
  const foeOnField=(state.enemy?state.enemy.respawnTicks:0)<=0;
  if(!foe&&!invader){
    const seenInbound=mem.seen&&state.tick-mem.seen.t<=60&&((base.y<13)?mem.seen.y<=14:mem.seen.y>=11);
    mem.pull=(base.hp<base.maxHp||seenInbound)?1:0;
  }
  if(mem.pull&&foeOnField&&!foe&&!invader&&!seenTgt){
    // 卡前院入口外侧的 +1 位（上家守 y=4 俯瞰 y=3 走廊；下家镜像），无则退前院带。
    const east=!mem.seen||mem.seen.x>=13;
    const cands=base.y<13
      ?(east?[[16,4],[16,3],[9,4],[12,3]]:[[9,4],[9,3],[16,4],[12,3]])
      :(east?[[16,21],[16,22],[9,21],[12,21]]:[[9,21],[9,22],[16,21],[12,21]]);
    let g=null;
    for(const c of cands)if(free(map,c[0],c[1])){g=c;break;}
    const step=g?follow(map,me,g[0],g[1]):-1;
    if(step>=0)return out(dirMove(step),false,'defend');
    if(me.fireCooldown<=0)return out('stay',true,'defend');
    return out('stay',false,'defend');
  }

  // 2b') 卡死检测（最低优先级，绝不抢交战/回防）：30 拍位移 <3 → 随机侧移 6 拍打破对称振荡。
  mem.trail.push(me.x*40+me.y);
  if(mem.trail.length>32)mem.trail.shift();
  if(mem.trail.length>=30){
    let xs=999,xe=0,ys=999,ye=0;
    for(const p of mem.trail){const x=(p/40)|0,y=p%40;if(x<xs)xs=x;if(x>xe)xe=x;if(y<ys)ys=y;if(y>ye)ye=y;}
    if(xe-xs<3&&ye-ys<3)mem.drift=8;
  }
  if(mem.drift>0){
    mem.drift--;
    const d=(state.random>>>2)%4;
    for(const k of [0,1,2,3]){
      const dd=(d+k)%4,nx=me.x+DD[dd][0],ny=me.y+DD[dd][1];
      if(free(map,nx,ny)&&!inDanger(map,{x:nx,y:ny},threats,2))return out(dirMove(dd),false,'flank');
    }
  }

  // 5) 进攻敌基地：命中列对齐 + 无钢 + 护盾窗。
  const hb=canHitBase(me,eb);
  if(hb&&!steelToBase(map,me,eb)){
    return out(me.dir===hb.dir?'stay':dirMove(hb.dir),me.fireCooldown<=0&&eb.shieldTicks<=2,'siege');
  }
  const targets=siegeTargets(map,eb);
  let best=null,bestD=1e9;
  for(const [x,y] of targets){const d=Math.abs(x-me.x)+Math.abs(y-me.y);if(d<bestD){bestD=d;best=[x,y];}}
  if(best){
    const step=follow(map,me,best[0],best[1]);
    if(step>=0)return out(dirMove(step),false,'advance');
  }
  const wy=eb.y<13?eb.y+2:eb.y-2,wx=me.x<13?6:19;
  const step=follow(map,me,wx,wy);
  if(step>=0)return out(dirMove(step),false,'advance');
  const mv=Math.abs(eb.x-me.x)>Math.abs(eb.y-me.y)?(eb.x>me.x?1:3):(eb.y>me.y?2:0);
  if(passable(map,me.x+DD[mv][0],me.y+DD[mv][1],mem.blocked))return out(dirMove(mv),me.fireCooldown<=0,'siege');
  return out('stay',me.fireCooldown<=0,'hold');
}
