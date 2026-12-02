// swe2-max · brawl v1
// 由 duel v3 改造：全员威胁模型 + 陷阱感知寻路 + 攻击计划；生存严格优先，点位次之。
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
function bfs(map,tx,ty,blocks,trap){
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
      if(blocks&&blocks(nx,ny))continue;
      dist[nc]=d;q.push(nc);
    }
  }
  return dist;
}
function ownPath(map,mz,dir){
  const pathX=[],pathY=[];let x=mz.x,y=mz.y,fatal=40;
  for(let i=0;i<30;i++){
    if(x<0||y<0||x>=G||y>=G){fatal=i;break;}
    const t=map[y][x];
    if(t===2||t===5){fatal=i;break;}
    pathX.push(x);pathY.push(y);
    if(t===1){fatal=i;break;}
    x+=DD[dir][0];y+=DD[dir][1];
  }
  const deathPhase=fatal<=3?0:Math.ceil((fatal-3)/3);
  return{pathX,pathY,fatal,deathPhase};
}

function decide(state){
  const me=state.self,map=state.map,tick=state.tick;
  if(!M||tick<M.tick)M={tick:-1,foes:{},own:[],prevEB:[],shotTick:-99};
  M.tick=tick;
  if(me.respawnTicks>0)return{move:'stay',fire:false,intent:'hold'};
  const X=me.x,Y=me.y;
  const invuln=Math.max(me.invincibleTicks|0,me.hurtTicks|0)>3;
  const protect=Math.max(me.invincibleTicks|0,me.hurtTicks|0)>0;

  // ---------- 追踪 ----------
  const allB=(state.radar?state.radar.bullets:[]);
  // 自弹预测剔除（MAX_BULLETS=2）
  for(const o of M.own){
    const age=tick-o.born;
    if(age>o.deathPhase){M.own.splice(M.own.indexOf(o),1);continue;}
    const idx=Math.min(3*age,o.pathX.length-1);o.expX=o.pathX[idx];o.expY=o.pathY[idx];
  }
  const seen=new Set(),enemyB=[];
  for(const b of allB){
    const k=b.x+','+b.y;if(seen.has(k))continue;seen.add(k);
    let mine=false;
    for(const o of M.own){if(b.dir===o.dir&&b.x===o.expX&&b.y===o.expY){mine=true;break;}}
    if(!mine)enemyB.push(b);
  }
  // 归属不明的“新弹”按出生点归因最近可见敌 -> 估计各敌冷却
  let fresh=null;
  for(const b of enemyB){
    let cont=false;
    for(const p of M.prevEB){
      if(p.dir!==b.dir)continue;
      const ex=p.x+3*DD[p.dir][0],ey=p.y+3*DD[p.dir][1];
      if(Math.abs(ex-b.x)<=1&&Math.abs(ey-b.y)<=1)cont=true;
      if(Math.abs(p.x-b.x)+Math.abs(p.y-b.y)<=3)cont=true;
    }
    if(!cont){fresh=b;break;}
  }
  M.prevEB=enemyB;

  // 敌档案：每 id 记忆最后已知位/向/弹匣
  const foes={};
  if(state.radar&&state.radar.tanks){
    for(const f of state.radar.tanks){
      foes[f.id]={x:f.x,y:f.y,dir:f.dir,hp:f.hp|0,inv:f.invincibleTicks|0,hurt:f.hurtTicks|0,rapid:(f.rapidTicks|0)>0,tick,vis:true};
      M.foes[f.id]=foes[f.id];
    }
  }
  if(fresh){
    // 新弹归因：离炮口最近的可见敌记其开火拍
    let best=null,bd=1e9;
    for(const id in foes){const f=foes[id];
      const mz=muzzleOf(f.x,f.y,f.dir);
      const d=Math.abs(mz.x-fresh.x)+Math.abs(mz.y-fresh.y);
      if(d<bd){bd=d;best=f;}
    }
    if(best&&bd<=6){best.shot=tick;M.shotTick=tick;}
    else M.shotTick=tick;
  }
  // 不可见敌：惯性外推≤4拍 作为“软威胁”
  const foeList=[];
  for(const id in M.foes){
    const f=M.foes[id],age=tick-f.tick;
    if(age>40)continue;
    let fx=f.x,fy=f.y;
    if(!f.vis&&age>0&&age<=4){
      const px=f.x+DD[f.dir][0]*age,py=f.y+DD[f.dir][1]*age;
      if(px>=0&&py>=0&&px<G-1&&py<G-1&&free(map,px,py)){fx=px;fy=py;}
    }
    foeList.push({id,x:fx,y:fy,dir:f.dir,vis:!!f.vis,inv:f.inv|0,hurt:f.hurt|0,rapid:f.rapid,hp:f.hp,age,shot:f.shot});
  }
  // 场上敌占格（寻路障碍用可见敌）
  const foeCells=[];
  for(const f of foeList)if(f.vis)for(const c of covOf(f.x,f.y))foeCells.push(c);
  const foeBlock=(x,y)=>{const c=x+y*G;for(const fc of foeCells)if(fc===c)return true;return false;};

  // ---------- 威胁 ----------
  const T0=new Set(),adv=[];
  let eBulletAliveNext=false;
  for(const b of enemyB){
    const s=sweep(map,b.x,b.y,b.dir,null);
    for(const c of s.cells)T0.add(c);
    if(s.alive){
      const s2=sweep(map,s.end.x,s.end.y,b.dir,null);
      for(const c of s2.cells)adv.push(c);
      if(s2.alive)eBulletAliveNext=true;
    }
  }
  // 各敌“可能有弹”：其射击拍未知 -> 6(4) 拍冷却内不重复
  const sols=[];
  for(const f of foeList){
    // 远敌(开火全图暴露但打不到我)不注入解：否则幽灵威胁压制一切走位
    const far=!f.vis||cheb(X,Y,f.x,f.y)>8;
    const cd=f.rapid?4:6;
    const armedNext=f.vis?(f.shot==null||tick+1>=f.shot+cd):f.age<=10;
    if(far||!armedNext)continue;
    if(f.vis){
      const mz=muzzleOf(f.x,f.y,f.dir);
      for(const c of sweep(map,mz.x,mz.y,f.dir,null).cells)T0.add(c);
    }
    const src=f.vis?f:{x:f.x,y:f.y,dir:f.dir};
    const poss=[{x:src.x,y:src.y}];
    for(let d=0;d<4;d++){
      const nx=src.x+DD[d][0],ny=src.y+DD[d][1];
      const clash=nx+1>=X&&nx<=X+1&&ny+1>=Y&&ny<=Y+1;
      if(free(map,nx,ny)&&!clash)poss.push({x:nx,y:ny});
    }
    for(const p of poss)for(let dir=0;dir<4;dir++){
      const mz=muzzleOf(p.x,p.y,dir);
      sols.push({cells:sweep(map,mz.x,mz.y,dir,null).cells,foe:f});
    }
  }
  // 纯陷阱图：某敌解覆盖、5步走位全在其中、且任何朝向都扫不中任一敌体
  const trap=new Uint8Array(G*G);
  {
    const killCov=new Set();
    for(const f of foeList)if(f.vis&&f.inv<=0)for(const c of covOf(f.x,f.y))killCov.add(c);
    for(let y=0;y<G-1;y++)for(let x=0;x<G-1;x++){
      if(!free(map,x,y))continue;
      const C=covOf(x,y);
      for(const s of sols){
        if(!covHas(s.cells,C))continue;
        let esc=false;
        for(let m=0;m<5&&!esc;m++){
          let ax=x,ay=y;
          if(m<4){const px=x+DD[m][0],py=y+DD[m][1];if(free(map,px,py)){ax=px;ay=py;}}
          if(!covHas(s.cells,covOf(ax,ay)))esc=true;
        }
        if(!esc){
          let kill=false;
          if(killCov.size)for(let d=0;d<4&&!kill;d++){
            const mz=muzzleOf(x,y,d);
            if(covHas(sweep(map,mz.x,mz.y,d,null).cells,[...killCov]))kill=true;
          }
          if(!kill)trap[x+y*G]=1;
          break;
        }
      }
    }
  }

  // ---------- 安全区 ----------
  const z=state.arena.safeZone;
  const zNow={min:z.min,max:z.max};
  const soon=z.nextShrinkTick!=null&&(z.nextShrinkTick-tick)<=15;
  const zEff=soon?{min:z.nextMin,max:25-z.nextMin}:zNow;
  const inZ=(x,y,zz)=>x>=zz.min&&y>=zz.min&&x+1<=zz.max&&y+1<=zz.max;
  const meInNow=inZ(X,Y,zNow);
  const distMe0=bfs(map,X,Y,foeBlock,trap);

  // ---------- 模式与目标 ----------
  // 近处敌数：被集火/残血 -> 风筝拉开与所有敌距离，只打孤立目标。
  let foesNear=0,foesClose=0,minFoeChe=99;
  for(const f of foeList){
    if(!f.vis||f.inv>0)continue;
    const che=cheb(X,Y,f.x,f.y);
    if(che<=6)foesNear++;
    if(che<=4)foesClose++;
    if(che<minFoeChe)minFoeChe=che;
  }
  let target=null;
  {
    let bv=1e9;
    for(const f of foeList){
      if(!f.vis||f.inv>0)continue;
      const che=cheb(X,Y,f.x,f.y);
      const v=che*10-(f.hp===1?8:0)-(f.hurt>0?3:0);
      if(che<=8&&v<bv){bv=v;target=f;}
    }
  }
  // 真正被夹击(≥2近敌)或残血被贴脸才风筝；否则继续觅食刷分
  const kite=foesClose>=2||(me.hp<=1&&minFoeChe<=3);
  let mode='advance',tx=13,ty=13;
  const cx=(zEff.min+zEff.max-1)>>1;
  tx=cx;ty=cx;
  const supply=state.arena.supply;
  if(!meInNow){mode='retreat';tx=cx;ty=cx;}
  else if(kite){
    mode='retreat';
    // 风筝目标：离最近敌最远的可达格（加权离群=反包围走位）
    let bv=-1e9;
    for(let y=0;y<G-1;y++)for(let x=0;x<G-1;x++){
      const dm=distMe0[x+y*G];if(dm>=30000||dm>12)continue;
      if(!inZ(x,y,zEff))continue;
      let mc=99;
      for(const f of foeList){if(!f.vis)continue;const c=cheb(x,y,f.x,f.y);if(c<mc)mc=c;}
      const v=mc*20-dm;
      if(v>bv){bv=v;tx=x;ty=y;}
    }
    target=null;
  }
  else if(supply&&supply.available&&cheb(X,Y,supply.x,supply.y)<=9&&(supply.type==='rapid'||me.hp<=1)){mode='resupply';tx=supply.x;ty=supply.y;}
  else if(target){mode='engage';}
  else if(!inZ(X,Y,zEff)){mode='advance';tx=cx;ty=cx;}

  // ---------- 攻击计划 ----------
  // 枚举敌周开火位：炮线覆盖敌当前覆盖格；(±1 偏置位优先 = 单向无伤位)
  let attackPlan=null;
  if(target){
    const fc=covOf(target.x,target.y);
    const cands=[];
    for(let d=0;d<4;d++)for(let r=1;r<=6;r++){
      const ax=target.x-DD[d][0]*r,ay=target.y-DD[d][1]*r;
      for(const off of [0,1]){
        const fx=ax+(d===0||d===2?off:0),fy=ay+(d===1||d===3?off:0);
        if(fx<0||fy<0||fx>=G-1||fy>=G-1||!free(map,fx,fy))continue;
        const mz=muzzleOf(fx,fy,d);
        const path=sweep(map,mz.x,mz.y,d,null).cells;
        if(!covHas(path,fc))continue;
        let pinned=true;
        for(const q of [[target.x-1,target.y],[target.x+1,target.y],[target.x,target.y-1],[target.x,target.y+1]]){
          if(free(map,q[0],q[1])&&!covHas(path,covOf(q[0],q[1])))pinned=false;
        }
        if(!pinned&&r>4)continue;
        const cheR=cheb(fx,fy,target.x,target.y);
        cands.push({fx,fy,d,pinned,cheR,bias:(d===0||d===2)?(fx-target.x):(fy-target.y)});
      }
    }
    if(cands.length){
      // 目标：开火位后侧approach格；+1 偏置(off==1)优先
      let best=null,bc=1e9;
      for(const p of cands){
        const gx=p.fx-DD[p.d][0],gy=p.fy-DD[p.d][1];
        const app=(gx>=0&&gy>=0&&free(map,gx,gy))?{x:gx,y:gy}:{x:p.fx,y:p.fy};
        const dm=distMe0[app.x+app.y*G];
        const cost=dm+(p.cheR>4?6:0)+(p.bias===1?0:4)+(p.pinned?0:3);
        if(cost<bc){bc=cost;best={...p,ax:app.x,ay:app.y};}
      }
      attackPlan=best;
    }
  }

  // ---------- 寻路 ----------
  if(target&&attackPlan){tx=attackPlan.ax;ty=attackPlan.ay;}
  let goal=null;
  for(let r=0;r<=7&&!goal;r++){
    let gv=1e9;
    for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){
      if(Math.abs(dx)!==r&&Math.abs(dy)!==r)continue;
      const nx=tx+dx,ny=ty+dy;
      if(nx<0||ny<0||nx>=G-1||ny>=G-1)continue;
      if(!free(map,nx,ny)||foeBlock(nx,ny))continue;
      const dm=distMe0[nx+ny*G];
      if(dm>=30000)continue;
      const v=dm+r*0.3;
      if(v<gv){gv=v;goal={x:nx,y:ny};}
    }
  }
  let sealed=false;
  if(goal){tx=goal.x;ty=goal.y;}
  else{
    sealed=true;
    let bv=1e9;
    for(let y=0;y<G-1;y++)for(let x=0;x<G-1;x++){
      const dm=distMe0[x+y*G];if(dm>=30000)continue;
      const v=manh(x,y,tx,ty)+dm*0.1;
      if(v<bv){bv=v;tx=x;ty=y;}
    }
  }
  const dist=bfs(map,tx,ty,foeBlock,trap);

  // ---------- 候选评估 ----------
  const cand=[];
  for(let m=0;m<5;m++){
    const dir=m<4?m:-1;
    let nx=X,ny=Y;
    if(dir>=0){
      const px=X+DD[dir][0],py=Y+DD[dir][1];
      if(free(map,px,py)&&!foeBlock(px,py)){nx=px;ny=py;}
    }
    const C=covOf(nx,ny);
    let hard=false;
    if(!invuln)for(const c of C)if(T0.has(c)){hard=true;break;}
    let dead1=false,exp=0;
    if(!invuln){
      for(const s of sols){
        if(!covHas(s.cells,C))continue;
        exp++;
        if(dead1)continue;
        let esc=false;
        for(let m2=0;m2<5&&!esc;m2++){
          const d2=m2<4?m2:-1;
          let ax=nx,ay=ny;
          if(d2>=0){
            const px2=nx+DD[d2][0],py2=ny+DD[d2][1];
            if(free(map,px2,py2)){ax=px2;ay=py2;}
          }
          const C2=covOf(ax,ay);
          if(covHas(s.cells,C2))continue;
          let h2=false;
          for(const ac of adv)if(covHas(ac,C2)){h2=true;break;}
          if(!h2)esc=true;
        }
        if(!esc)dead1=true;
      }
    }
    // 出圈罚：圈外持续掉甲 = 慢性死亡
    let zonePen=0;
    if(!inZ(nx,ny,zNow))zonePen+=meInNow?4000:40;
    else if(soon&&!inZ(nx,ny,zEff))zonePen+=meInNow?600:10;
    let aim=0;
    const faceDir=dir>=0?dir:me.dir;
    if(faceDir>=0){
      const mz=muzzleOf(nx,ny,faceDir);
      const s=sweep(map,mz.x,mz.y,faceDir,null);
      for(const f of foeList){
        if(!f.vis||f.inv>0||f.hurt>0)continue;
        if(covHas(s.cells,covOf(f.x,f.y))){aim+=dir>=0?15:10;break;}
      }
    }
    let mutual=false;
    if(dead1){
      const cd2=dir>=0?dir:me.dir;
      if(cd2>=0){
        const mz=muzzleOf(nx,ny,cd2);
        const sc=sweep(map,mz.x,mz.y,cd2,null).cells;
        for(const f of foeList){
          if(!f.vis||f.inv>0)continue;
          if(covHas(sc,covOf(f.x,f.y))){mutual=true;break;}
        }
      }
    }
    const planBonus=(attackPlan&&dir===attackPlan.d&&nx===attackPlan.fx&&ny===attackPlan.fy)?45:0;
    cand.push({m,nx,ny,dir,hard,dead1,mutual,exp,zonePen,aim,planBonus,d:dist[nx+ny*G]});
  }
  let best=null,bs=-1e18;
  for(const c of cand){
    // brawl 生存严格优先：互灭位也基本不取（命 > 任何分）
    const deadPen=c.dead1?(c.mutual?-2000:-4000):0;
    const s=(c.hard?-9000:0)+deadPen-c.exp*4-c.zonePen+c.aim+c.planBonus-Math.min(c.d,30)*4+(((state.random>>>(c.m*3))&3)*0.25);
    if(s>bs){bs=s;best=c;}
  }
  const move=best.dir>=0?MV[best.dir]:'stay';
  const trapped=best.hard;

  // ---------- 开火 ----------
  const armed=me.fireCooldown<=0&&M.own.length<2;
  let fire=false;
  if(armed&&!protect){
    const mz=muzzleOf(X,Y,me.dir);
    let first=null,hd=0,firstFoe=null;
    {
      let x=mz.x,y=mz.y;
      for(let i=0;i<=8;i++){
        if(x<0||y<0||x>=G||y>=G){first='out';break;}
        const t=map[y][x],c=x+y*G;
        let hitFoe=false;
        for(const f of foeList){
          if(!f.vis||f.inv>0||f.hurt>0)continue;
          if(covOf(f.x,f.y).includes(c)){hitFoe=true;firstFoe=f;break;}
        }
        if(hitFoe){first='foe';hd=i;break;}
        if(t===1){first='brick';hd=i;break;}
        if(t===2){first='steel';hd=i;break;}
        x+=DD[me.dir][0];y+=DD[me.dir][1];
      }
      if(!first)first='none';
    }
    if(first==='foe'&&firstFoe){
      const vert=me.dir===0||me.dir===2;
      let esc=true;
      if(vert){
        if(firstFoe.x===X-1)esc=free(map,firstFoe.x-1,firstFoe.y);
        else if(firstFoe.x===X)esc=free(map,firstFoe.x+1,firstFoe.y);
        else esc=false;
      }else{
        if(firstFoe.y===Y-1)esc=free(map,firstFoe.x,firstFoe.y-1);
        else if(firstFoe.y===Y)esc=free(map,firstFoe.x,firstFoe.y+1);
        else esc=false;
      }
      // 命中+1、击毁+3：实目标在线即射——远距狙击也是免费分(冷却6拍代价低)
      if(!esc||hd<=7||!trapped)fire=true;
    }else if(first==='brick'&&hd<=5){
      const gx=tx>X?1:tx<X?-1:0,gy=ty>Y?1:ty<Y?-1:0;
      const dvx=DD[me.dir][0],dvy=DD[me.dir][1];
      const toward=(dvx&&dvx===gx)||(dvy&&dvy===gy);
      if(sealed||toward)fire=true;
    }
    // 被困时对炮互湮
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
    const p=ownPath(map,mz,me.dir);
    if(p.pathX.length)M.own.push({dir:me.dir,born:tick,pathX:p.pathX,pathY:p.pathY,deathPhase:p.deathPhase,expX:p.pathX[0],expY:p.pathY[0]});
    if(M.own.length>2)M.own.shift();
  }
  const intent=mode==='engage'?'pursue':(mode==='advance'?'advance':mode);
  return{move,fire,intent};
}
