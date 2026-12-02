// swe2-max · duel v3
// 两层威胁模型 + 可达性回退寻路 + 拆砖开路。
// 防线：本拍弹线(T0) ∪ 敌下拍全部炮口解(pos'×dir')；+1 偏置位 = 零暴露位。
// 进攻：朝向预置 -> 近距/封锁逃逸射击；弹尽时对炮互湮；攻城卡护盾窗避复活线。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const MV = ['up','right','down','left'];
const G = 26;
let M = null;

function pass(map,x,y){const t=map[y][x];return t===0||t===4;}
function free(map,x,y){
  return x>=0&&y>=0&&x<G-1&&y<G-1&&pass(map,x,y)&&pass(map,x+1,y)&&pass(map,x,y+1)&&pass(map,x+1,y+1);
}
function muzzleOf(x,y,dir){
  if(dir===0)return{x,y:y-1};
  if(dir===1)return{x:x+2,y};
  if(dir===2)return{x,y:y+2};
  return{x:x-1,y};
}
function covOf(x,y){return[x+y*G,x+1+y*G,x+(y+1)*G,x+1+(y+1)*G];}
function covHas(cells,C){for(let i=0;i<cells.length;i++)for(let j=0;j<4;j++)if(cells[i]===C[j])return true;return false;}
function sweep(map,sx,sy,dir,block){
  const cells=[];let x=sx,y=sy,last=null,alive=true;
  for(let i=0;i<=3;i++){
    if(x<0||y<0||x>=G||y>=G){alive=false;break;}
    const t=map[y][x];
    if(t===2||t===5){cells.push(x+y*G);alive=false;break;}
    cells.push(x+y*G);last={x,y};
    if(t===1){alive=false;break;}
    if(block&&block(x,y)){alive=false;break;}
    x+=DD[dir][0];y+=DD[dir][1];
  }
  return{cells,end:last,alive};
}
function cheb(ax,ay,bx,by){const dx=ax>bx?ax-bx:bx-ax,dy=ay>by?ay-by:by-ay;return dx>dy?dx:dy;}
function manh(ax,ay,bx,by){return Math.abs(ax-bx)+Math.abs(ay-by);}
function bfs(map,tx,ty,foeBlock,trap){
  const dist=new Int16Array(G*G).fill(30000);
  if(tx<0||ty<0||tx>=G-1||ty>=G-1||!free(map,tx,ty))return dist;
  const q=[tx+ty*G];dist[tx+ty*G]=0;
  for(let h=0;h<q.length;h++){
    const c=q[h],cx=c%G,cy=(c/G)|0,d=dist[c]+1;
    for(let dr=0;dr<4;dr++){
      const nx=cx+DD[dr][0],ny=cy+DD[dr][1];
      if(nx<0||ny<0||nx>=G-1||ny>=G-1)continue;
      const nc=nx+ny*G;
      if(dist[nc]<=d)continue;
      if(!free(map,nx,ny))continue;
      if(trap&&trap[nc])continue;
      if(foeBlock&&nx+1>=foeBlock.x&&nx<=foeBlock.x+1&&ny+1>=foeBlock.y&&ny<=foeBlock.y+1)continue;
      dist[nc]=d;q.push(nc);
    }
  }
  return dist;
}
function ownPath(map,mz,dir,foeCov){
  const pathX=[],pathY=[];let x=mz.x,y=mz.y,fatal=40;
  for(let i=0;i<30;i++){
    if(x<0||y<0||x>=G||y>=G){fatal=i;break;}
    const t=map[y][x];
    if(t===2||t===5){fatal=i;break;}
    pathX.push(x);pathY.push(y);
    if(t===1){fatal=i;break;}
    if(foeCov&&foeCov.has(x+y*G)){fatal=i;break;}
    x+=DD[dir][0];y+=DD[dir][1];
  }
  const deathPhase=fatal<=3?0:Math.ceil((fatal-3)/3);
  return{pathX,pathY,fatal,deathPhase};
}

function decide(state){
  const me=state.self,map=state.map,tick=state.tick;
  if(!M||tick<M.tick)M={tick:-1,foe:null,own:null,enemyShot:-99,prevEB:[]};
  M.tick=tick;
  if(me.respawnTicks>0)return{move:'stay',fire:false,intent:'hold'};
  const X=me.x,Y=me.y;

  // ---------- 追踪 ----------
  const allB=(state.radar?state.radar.bullets:[]).concat(state.baseRadar?state.baseRadar.bullets:[]);
  const seen=new Set(),enemyB=[];
  if(M.own){
    const age=tick-M.own.born;
    if(age>M.own.deathPhase)M.own=null;
    else{const idx=Math.min(3*age,M.own.pathX.length-1);M.own.expX=M.own.pathX[idx];M.own.expY=M.own.pathY[idx];}
  }
  for(const b of allB){
    const k=b.x+','+b.y;if(seen.has(k))continue;seen.add(k);
    if(M.own&&b.dir===M.own.dir&&b.x===M.own.expX&&b.y===M.own.expY)continue;
    enemyB.push(b);
  }
  let fresh=false;
  for(const b of enemyB){
    let cont=false;
    for(const p of M.prevEB){
      if(p.dir!==b.dir)continue;
      const ex=p.x+3*DD[p.dir][0],ey=p.y+3*DD[p.dir][1];
      if(Math.abs(ex-b.x)<=1&&Math.abs(ey-b.y)<=1)cont=true;
      if(Math.abs(p.x-b.x)+Math.abs(p.y-b.y)<=3)cont=true;
    }
    if(!cont)fresh=true;
  }
  if(fresh&&tick-M.enemyShot>2)M.enemyShot=tick;
  M.prevEB=enemyB;

  const foe=(state.radar&&state.radar.tanks[0])||(state.baseRadar&&state.baseRadar.tanks[0])||null;
  if(foe){
    const inv=foe.invincibleTicks|0;
    M.foe={x:foe.x,y:foe.y,dir:foe.dir,inv,tick};
  }
  const foeNow=foe?{x:foe.x,y:foe.y,dir:foe.dir,inv:foe.invincibleTicks|0}:null;
  // 短时隐身(草丛)：按最后朝向惯性外推 ≤6 拍
  let foeProj=null;
  if(!foeNow&&M.foe&&tick-M.foe.tick<=6&&state.enemy.respawnTicks<=0){
    const age=tick-M.foe.tick;
    let px=M.foe.x+DD[M.foe.dir][0]*age,py=M.foe.y+DD[M.foe.dir][1]*age;
    if(px<0||py<0||px>=G-1||py>=G-1||!free(map,px,py)){px=M.foe.x;py=M.foe.y;}
    foeProj={x:px,y:py,dir:M.foe.dir,inv:0};
  }
  const foeRef=foeNow||foeProj||((M.foe&&tick-M.foe.tick<=24)?M.foe:null);
  const foeCov=foeNow?new Set(covOf(foeNow.x,foeNow.y)):null;
  const foeBlockFn=foeCov?(x,y)=>foeCov.has(x+y*G):null;

  // ---------- 威胁 ----------
  const T0=new Set(),adv=[];
  let eBulletAliveNext=false;
  for(const b of enemyB){
    const s=sweep(map,b.x,b.y,b.dir,foeBlockFn);
    for(const c of s.cells)T0.add(c);
    if(s.alive){
      const s2=sweep(map,s.end.x,s.end.y,b.dir,foeBlockFn);
      adv.push(s2.cells);
      if(s2.alive)eBulletAliveNext=true;
    }
  }
  const enemyArmed=tick>=M.enemyShot+7&&enemyB.length===0;
  const enemyArmedNext=tick+1>=M.enemyShot+8&&!eBulletAliveNext;
  if(enemyArmed&&foeNow){
    const mz=muzzleOf(foeNow.x,foeNow.y,foeNow.dir);
    for(const c of sweep(map,mz.x,mz.y,foeNow.dir,null).cells)T0.add(c);
  }
  const sols=[];
  const solFoe=foeNow||foeProj;
  if(solFoe&&enemyArmedNext){
    const poss=[{x:solFoe.x,y:solFoe.y}];
    for(let d=0;d<4;d++){
      const nx=solFoe.x+DD[d][0],ny=solFoe.y+DD[d][1];
      const clash=nx+1>=X&&nx<=X+1&&ny+1>=Y&&ny<=Y+1;
      if(free(map,nx,ny)&&!clash)poss.push({x:nx,y:ny});
    }
    for(const p of poss)for(let dir=0;dir<4;dir++){
      const mz=muzzleOf(p.x,p.y,dir);
      sols.push(sweep(map,mz.x,mz.y,dir,null).cells);
    }
  }
  const staleSols=[];
  if(!solFoe&&foeRef&&enemyArmedNext&&tick-foeRef.tick<=16){
    for(let dir=0;dir<4;dir++){
      const mz=muzzleOf(foeRef.x,foeRef.y,dir);
      staleSols.push(sweep(map,mz.x,mz.y,dir,null).cells);
    }
  }
  // 陷阱图：格c被某敌解覆盖且五步走位全部仍在该解内 = 必杀区；寻路绕行。
  // 但若该格存在朝向可扫中敌体的炮线（互灭格），下拍我先发制人 -> 不算纯陷阱，可通行。
  const trap=new Uint8Array(G*G);
  if(sols.length){
    const ovN=foeNow?(x,y)=>x+1>=foeNow.x&&x<=foeNow.x+1&&y+1>=foeNow.y&&y<=foeNow.y+1:null;
    const fcNow=foeNow&&foeNow.inv<=0?covOf(foeNow.x,foeNow.y):null;
    for(let y=0;y<G-1;y++)for(let x=0;x<G-1;x++){
      if(!free(map,x,y))continue;
      const C=covOf(x,y);
      for(const s of sols){
        if(!covHas(s,C))continue;
        let esc=false;
        for(let m=0;m<5&&!esc;m++){
          let ax=x,ay=y;
          if(m<4){
            const px=x+DD[m][0],py=y+DD[m][1];
            if(free(map,px,py)&&!(ovN&&ovN(px,py))){ax=px;ay=py;}
          }
          if(!covHas(s,covOf(ax,ay)))esc=true;
        }
        if(!esc){
          let kill=false;
          if(fcNow)for(let d=0;d<4&&!kill;d++){
            const mz=muzzleOf(x,y,d);
            if(covHas(sweep(map,mz.x,mz.y,d,null).cells,fcNow))kill=true;
          }
          if(!kill)trap[x+y*G]=1;
          break;
        }
      }
    }
  }

  // ---------- 模式与目标 ----------
  const myBase=state.base,eBase=state.enemyBase;
  const spawn={x:eBase.x,y:eBase.y<13?eBase.y+2:eBase.y-2};
  // 基地警报记忆：警报或掉血后保持一段守备窗
  if(myBase.alert||(M.baseHp!=null&&myBase.hp<M.baseHp))M.alertUntil=tick+45;
  M.baseHp=myBase.hp;
  const foeVis=foeNow||foeProj;
  // 敌入我半场即回防截击（A方守 y>=13，B方守 y<=12）
  const foeInHalf=foeVis&&(myBase.y<13?foeVis.y<=12:foeVis.y>=13);
  const radarFoe=state.baseRadar&&state.baseRadar.tanks.length>0;
  const respawning=state.enemy.respawnTicks>0;
  const defend=(myBase.alert||radarFoe||foeInHalf||tick<=M.alertUntil)&&!respawning;
  // 完全失联不再蹲守：默认推进压基地（被动对手蹲1800t必平，前压才有胜机）
  let mode='advance',tx=eBase.x,ty=eBase.y<13?eBase.y+3:eBase.y-3;
  if(defend){mode='defend';
    if(foeRef){tx=foeRef.x;ty=foeRef.y;}
    else{tx=myBase.x;ty=myBase.y+6*(myBase.y<13?1:-1);}
  }
  else if(foeVis){mode='engage';
    const fv=foeVis,dx=fv.x-X,dy=fv.y-Y;
    if(Math.abs(dy)>=Math.abs(dx)){tx=fv.x+1;ty=fv.y+(dy>0?-3:3);}
    else{ty=fv.y+1;tx=fv.x+(dx>0?-3:3);}
  }
  else if(respawning||cheb(X,Y,eBase.x,eBase.y)<=6){mode='siege';
    tx=eBase.x;ty=eBase.y<13?eBase.y+3:eBase.y-3;
    // 敌将复活且我贴近其出生口袋 -> 撤离转回中场守备点(出生点被占会挤位，无敌期换命必亏)
    if(respawning&&state.enemy.respawnTicks<=10&&cheb(X,Y,spawn.x,spawn.y)<=7){tx=eBase.x;ty=myBase.y<13?9:16;}
  }
  else if(foeRef){mode='pursue';tx=foeRef.x;ty=foeRef.y;}

  const foeBlock=foeRef;
  const overlapNow=(x,y)=>foeNow&&x+1>=foeNow.x&&x<=foeNow.x+1&&y+1>=foeNow.y&&y<=foeNow.y+1;
  const overlap=(x,y)=>foeBlock&&x+1>=foeBlock.x&&x<=foeBlock.x+1&&y+1>=foeBlock.y&&y<=foeBlock.y+1;
  // 目标候选：目标点本身 + 外围环格；按真实可达距离 distMe 排序，逐环取最近可达者。
  const distMe=bfs(map,X,Y,foeBlock,trap);
  let goal=null;
  for(let r=0;r<=7&&!goal;r++){
    let gv=1e9;
    for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){
      if(Math.abs(dx)!==r&&Math.abs(dy)!==r)continue;
      const nx=tx+dx,ny=ty+dy;
      if(nx<0||ny<0||nx>=G-1||ny>=G-1)continue;
      if(!free(map,nx,ny)||overlap(nx,ny))continue;
      const dm=distMe[nx+ny*G];
      if(dm>=30000)continue;
      const v=dm+r*0.3;
      if(v<gv){gv=v;goal={x:nx,y:ny};}
    }
  }
  let sealed=false;
  if(goal){tx=goal.x;ty=goal.y;}
  else{
    // 目标区域被钢墙彻底封锁：退而求其次，走到可达域中离目标曼哈顿最近的袋口。
    sealed=true;
    let bv=1e9;
    for(let y=0;y<G-1;y++)for(let x=0;x<G-1;x++){
      const dm=distMe[x+y*G];if(dm>=30000)continue;
      const v=manh(x,y,tx,ty)+dm*0.1;
      if(v<bv){bv=v;tx=x;ty=y;}
    }
  }
  let attackPlan=null;
  // 攻击计划：枚举 (开火格 × 朝向) 弹道命中敌覆盖的方案；目标=前置格，
  // 末步移动方向恰为炮向 -> 到位即面向正确，下拍开火。pinned 敌(离不开弹道)允许远距。
  if(foeNow&&foeNow.inv<=0&&mode!=='siege'){
    const fc=covOf(foeNow.x,foeNow.y);
    const foeCovs=[fc];
    for(let d=0;d<4;d++){
      const nx=foeNow.x+DD[d][0],ny=foeNow.y+DD[d][1];
      if(nx>=0&&ny>=0&&nx<G-1&&ny<G-1&&free(map,nx,ny))foeCovs.push(covOf(nx,ny));
    }
    let bestC=1e9,ag=null;
    for(let y=0;y<G-1;y++)for(let x=0;x<G-1;x++){
      if(!free(map,x,y))continue;
      if(foeNow&&x+1>=foeNow.x&&x<=foeNow.x+1&&y+1>=foeNow.y&&y<=foeNow.y+1)continue;
      for(let d=0;d<4;d++){
        const mz=muzzleOf(x,y,d);
        const path=[];let px=mz.x,py=mz.y;
        for(let i=0;i<26;i++){
          if(px<0||py<0||px>=G||py>=G)break;
          const t=map[py][px];if(t===2||t===5)break;
          path.push(px+py*G);
          if(t===1)break;
          px+=DD[d][0];py+=DD[d][1];
        }
        if(!covHas(path,fc))continue;
        let pinned=true;
        for(const fcv of foeCovs)if(!covHas(path,fcv)){pinned=false;break;}
        if(!pinned&&cheb(x,y,foeNow.x,foeNow.y)>5)continue;
        const ax=x-DD[d][0],ay=y-DD[d][1];
        if(ax<0||ay<0||ax>=G-1||ay>=G-1||!free(map,ax,ay))continue;
        const dm=distMe[ax+ay*G];
        if(dm>=30000)continue;
        const cost=dm+(path.length>4?2:0);
        if(cost<bestC){bestC=cost;ag={ax,ay,fx:x,fy:y,fd:d};}
      }
    }
    if(ag){tx=ag.ax;ty=ag.ay;attackPlan=ag;}
  }
  const dist=bfs(map,tx,ty,foeBlock,trap);

  // ---------- 候选移动 ----------
  // 无敌仅剩<=3拍时提前尊重威胁，避免无敌一结束就暴毙。
  const invuln=me.invincibleTicks>3;
  const cand=[];
  for(let m=0;m<5;m++){
    const dir=m<4?m:-1;
    let nx=X,ny=Y;
    if(dir>=0){
      const px=X+DD[dir][0],py=Y+DD[dir][1];
      if(free(map,px,py)&&!overlapNow(px,py)){nx=px;ny=py;}
    }
    const C=covOf(nx,ny);
    let hard=false;
    if(!invuln)for(const c of C)if(T0.has(c)){hard=true;break;}
    let dead1=false,exp=0;
    if(!invuln){
      for(const cells of sols){
        if(!covHas(cells,C))continue;
        exp++;
        if(dead1)continue;
        let esc=false;
        for(let m2=0;m2<5&&!esc;m2++){
          const d2=m2<4?m2:-1;
          let ax=nx,ay=ny;
          if(d2>=0){
            const px2=nx+DD[d2][0],py2=ny+DD[d2][1];
            if(free(map,px2,py2)&&!overlapNow(px2,py2)){ax=px2;ay=py2;}
          }
          const C2=covOf(ax,ay);
          if(covHas(cells,C2))continue;
          let h2=false;
          for(const ac of adv)if(covHas(ac,C2)){h2=true;break;}
          if(!h2)esc=true;
        }
        if(!esc)dead1=true;
      }
    }
    let staleExp=0;
    if(!invuln)for(const cells of staleSols)if(covHas(cells,C))staleExp++;
    let spawnPen=0;
    if(respawning&&!invuln){
      const chebS=cheb(nx,ny,spawn.x,spawn.y);
      if(chebS<=4)spawnPen+=8;
      if(state.enemy.respawnTicks<=16){
        if(spawn.x>=nx&&spawn.x<=nx+1&&Math.abs(ny-spawn.y)<=6)spawnPen+=30;
        if(spawn.y>=ny&&spawn.y<=ny+1&&Math.abs(nx-spawn.x)<=6)spawnPen+=30;
      }
    }
    let aim=0;
    const faceDir=dir>=0?dir:me.dir;
    if(faceDir>=0){
      const mz=muzzleOf(nx,ny,faceDir);
      const s=sweep(map,mz.x,mz.y,faceDir,null);
      if(foeNow&&foeNow.inv<=0&&covHas(s.cells,covOf(foeNow.x,foeNow.y)))aim+=dir>=0?15:10;
      if(eBase.hp>0&&covHas(s.cells,covOf(eBase.x,eBase.y)))aim+=dir>=0?12:8;
    }
    // 互灭格判定：走到这步虽必死，但我的炮线也能扫中敌体 -> 防守时可换命解围。
    let mutual=false;
    if(dead1&&foeNow&&foeNow.inv<=0){
      const cd=dir>=0?dir:me.dir;
      if(cd>=0){
        const mz=muzzleOf(nx,ny,cd);
        if(covHas(sweep(map,mz.x,mz.y,cd,null).cells,covOf(foeNow.x,foeNow.y)))mutual=true;
      }
    }
    // 可逃逸的暴露近乎无代价(只是耗一拍走位+空敌冷却)；防守突进时更低。
    const expW=mode==='defend'?1:5;
    // 计划末步：进入开火格且方向恰为炮向 -> 大额加成保证执行。
    const planBonus=(attackPlan&&dir===attackPlan.fd&&nx===attackPlan.fx&&ny===attackPlan.fy)?45:0;
    cand.push({m,nx,ny,dir,hard,dead1,mutual,exp,staleExp,spawnPen,aim,planBonus,expW,d:dist[nx+ny*G]});
  }
  let best=null,bs=-1e18;
  for(const c of cand){
    const deadPen=c.dead1?(c.mutual?(mode==='defend'?-60:-500):-4000):0;
    // d 封顶 30 步(-120)：被陷阱图封死的“远”格仍须排在真实死亡格之前。
    const s=(c.hard?-9000:0)+deadPen-c.exp*c.expW-c.staleExp*6-c.spawnPen+c.aim+c.planBonus-Math.min(c.d,30)*4+(((state.random>>>(c.m*3))&3)*0.25);
    if(s>bs){bs=s;best=c;}
  }
  const move=best.dir>=0?MV[best.dir]:'stay';
  const trapped=best.hard;

  // ---------- 开火 ----------
  const armed=me.fireCooldown<=0&&!M.own;
  let fire=false;
  if(armed&&!invuln){
    const mz=muzzleOf(X,Y,me.dir);
    let first=null,hd=0;
    {
      let x=mz.x,y=mz.y;
      for(let i=0;i<=8;i++){
        if(x<0||y<0||x>=G||y>=G){first='out';break;}
        const t=map[y][x],c=x+y*G;
        if(foeCov&&foeNow.inv<=0&&foeCov.has(c)){first='foe';hd=i;break;}
        if(t===5){first=(x>=myBase.x&&x<=myBase.x+1&&y>=myBase.y&&y<=myBase.y+1)?'mybase':'ebase';hd=i;break;}
        if(t===1){first='brick';hd=i;break;}
        if(t===2){first='steel';hd=i;break;}
        x+=DD[me.dir][0];y+=DD[me.dir][1];
      }
      if(!first)first='none';
    }
    if(first==='foe'&&foeNow){
      const vert=me.dir===0||me.dir===2;
      let esc=true;
      if(vert){
        if(foeNow.x===X-1)esc=free(map,foeNow.x-1,foeNow.y);
        else if(foeNow.x===X)esc=free(map,foeNow.x+1,foeNow.y);
        else esc=false;
      }else{
        if(foeNow.y===Y-1)esc=free(map,foeNow.x,foeNow.y-1);
        else if(foeNow.y===Y)esc=free(map,foeNow.x,foeNow.y+1);
        else esc=false;
      }
      const foeAxis=foeNow.dir===0||foeNow.dir===2;
      const parallel=(vert&&foeAxis)||(!vert&&!foeAxis);
      if(!esc||hd<=4||parallel)fire=true;
    }else if(first==='ebase'&&eBase.shieldTicks<=0)fire=true;
    else if(first==='brick'&&hd<=6){
      // 拆砖：目标不可达(被砖封路) 或 砖在目标方向上
      const gx=tx>X?1:tx<X?-1:0,gy=ty>Y?1:ty<Y?-1:0;
      const dvx=DD[me.dir][0],dvy=DD[me.dir][1];
      const toward=(dvx&&dvx===gx)||(dvy&&dvy===gy);
      if(sealed||toward)fire=true;
    }
    // 盲推走廊预防射击：草边敌不可见，正前长直道放空炮可击杀隐形突进者或与其弹互湮。
    if(!fire&&!foeNow&&(mode==='advance'||mode==='pursue')&&best.dir===me.dir&&(first==='none'||hd>=4))fire=true;
    if(!fire&&trapped){
      for(const b of enemyB){
        const vert=me.dir===0||me.dir===2;
        if((vert?b.dir===0||b.dir===2:b.dir===1||b.dir===3)&&b.dir!==me.dir){
          let x=mz.x,y=mz.y,found=false;
          for(let i=0;i<=4;i++){
            if(x<0||y<0||x>=G||y>=G)break;
            const t=map[y][x];if(t===1||t===2||t===5)break;
            if(x===b.x&&y===b.y){found=true;break;}
            x+=DD[me.dir][0];y+=DD[me.dir][1];
          }
          if(found){
            let ax=mz.x,ay=mz.y,bx=b.x,by=b.y,ok=false;
            for(let k=0;k<4;k++){
              if(ax===bx&&ay===by){ok=true;break;}
              const nax=ax+DD[me.dir][0],nay=ay+DD[me.dir][1];
              const nbx=bx+DD[b.dir][0],nby=by+DD[b.dir][1];
              if(nax===bx&&nay===by&&nbx===ax&&nby===ay){ok=true;break;}
              ax=nax;ay=nay;bx=nbx;by=nby;
            }
            if(ok)fire=true;
          }
        }
      }
    }
  }
  if(fire){
    const mz=muzzleOf(X,Y,me.dir);
    // 不传入 foeCov：追踪按“穿透敌体”预测；若真命中，只是高估弹体寿命(保守)。
    const p=ownPath(map,mz,me.dir,null);
    if(p.pathX.length)M.own={dir:me.dir,born:tick,pathX:p.pathX,pathY:p.pathY,deathPhase:p.deathPhase,expX:p.pathX[0],expY:p.pathY[0]};
  }
  const intent=(mode==='defend'||mode==='guard')?'defend':mode==='siege'?'siege':(mode==='engage'||mode==='pursue')?'pursue':'advance';
  return{move,fire,intent};
}
