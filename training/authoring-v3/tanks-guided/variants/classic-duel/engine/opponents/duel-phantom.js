// 经典双人坦克对决（2.3.0）公开陪练 · 强敌 · 幻影决斗者（原生基地攻防与+1单向位压制）
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let M = null;

function okT(t){return t===0||t===4;}
function free(map,x,y){
  return x>=0&&y>=0&&x+1<26&&y+1<26
    &&okT(map[y][x])&&okT(map[y][x+1])&&okT(map[y+1][x])&&okT(map[y+1][x+1]);
}
function overlaps(x,y,t){return x<t.x+2&&x+2>t.x&&y<t.y+2&&y+2>t.y;}

// 代价寻路：goal 判定 mode：'near'贴邻(默认) / 'on'格在脚印内 / 'exact'左上角恰为该格。
function pathStep(map,sx,sy,tx,ty,costFn,mode,wallFn){
  const at=mode==='exact'?(x,y)=>x===tx&&y===ty
         :mode==='on'?(x,y)=>x<=tx&&tx<=x+1&&y<=ty&&ty<=y+1
         :(x,y)=>Math.abs(x-tx)<=1&&Math.abs(y-ty)<=1;
  if(at(sx,sy))return{dir:-2,cost:0};
  const dist=new Map([[sx+','+sy,0]]),first=new Map(),q=[[sx,sy]];
  for(let i=0;i<q.length&&i<1500;i++){
    const [x,y]=q[i];const d0=dist.get(x+','+y);
    for(let d=0;d<4;d++){
      const nx=x+DD[d][0],ny=y+DD[d][1],k=nx+','+ny;
      if(!free(map,nx,ny)||(wallFn&&wallFn(nx,ny)))continue;
      const w=d0+1+costFn(nx,ny);
      if(dist.has(k)&&dist.get(k)<=w)continue;
      dist.set(k,w);
      first.set(k,first.has(x+','+y)?first.get(x+','+y):d);
      if(at(nx,ny))return{dir:first.get(k),cost:w};
      let j=q.length;
      while(j>i+1&&dist.get(q[j-1][0]+','+q[j-1][1])>w)j--;
      q.splice(j,0,[nx,ny]);
    }
  }
  return{dir:-1,cost:1e9};
}

// 沿 dir 的弹道终点；bases 传 {mine:{x,y},foe:{x,y}} 区分归属。
function shotResult(map,me,dir,foe,bases){
  let x,y;
  if(dir===0){x=me.x;y=me.y-1;}
  else if(dir===1){x=me.x+2;y=me.y;}
  else if(dir===2){x=me.x;y=me.y+2;}
  else{x=me.x-1;y=me.y;}
  const d=DD[dir];
  for(let step=0;step<30;step++){
    if(x<0||y<0||x>25||y>25)return{k:'edge',d:step};
    const t=map[y][x];
    if(t===2)return{k:'steel',d:step};
    if(t===1)return{k:'brick',d:step};
    if(t===5){
      const eb=bases&&bases.foe;
      const inFoe=eb&&x>=eb.x&&x<eb.x+2&&y>=eb.y&&y<eb.y+2;
      return{k:inFoe?'base':'ownbase',d:step,x,y};
    }
    if(foe&&x>=foe.x&&x<foe.x+2&&y>=foe.y&&y<foe.y+2)return{k:'foe',d:step};
    x+=d[0];y+=d[1];
  }
  return{k:'edge',d:30};
}

function dangerAt(map,bullets,x,y,horizon){
  for(const b of bullets){
    let bx=b.x,by=b.y;const d=DD[b.dir];
    if(bx>=x&&bx<=x+1&&by>=y&&by<=y+1)return true;
    for(let s=1;s<=horizon*3;s++){
      bx+=d[0];by+=d[1];
      if(bx<0||by<0||bx>25||by>25)break;
      if(bx>=x&&bx<=x+1&&by>=y&&by<=y+1)return true;
      const t=map[by][bx];
      if(t===2||t===1||t===5)break;
    }
  }
  return false;
}

function canHit(me,foe){
  const ox=me.x-foe.x,oy=me.y-foe.y;
  if((ox===0||ox===1)&&me.y!==foe.y)return{dir:me.y<foe.y?2:0,vert:true};
  if((oy===0||oy===1)&&me.x!==foe.x)return{dir:me.x<foe.x?1:3,vert:false};
  return null;
}
function canHitMe(me,foe){
  const ox=foe.x-me.x,oy=foe.y-me.y;
  if((ox===0||ox===1)&&me.y!==foe.y)return{dir:foe.y<me.y?2:0,vert:true};
  if((oy===0||oy===1)&&me.x!==foe.x)return{dir:foe.x<me.x?1:3,vert:false};
  return null;
}
// 敌开火当拍覆盖（炮口起 4 格）→ 我在此带内 = 敌转向+开火同拍即死。
function inInstantZone(x,y,foe){
  const rel=canHitMe({x,y},foe);
  if(!rel)return false;
  return rel.vert?Math.abs(y-foe.y)<=5:Math.abs(x-foe.x)<=5;
}
function baseRect(b){return{x:b.x,y:b.y};}
function siegeSpots(map,eb){
  const rows=eb.y<13?[2,3]:[23,22];
  const out=[];
  for(const y of rows)for(const x of [12,13])if(free(map,x,y))out.push([x,y]);
  return out;
}
// 守家锚点：基地前院带（钢墙与基地之间）。
function defendSpots(map,base,seenX){
  const y=base.y<13?base.y+3:base.y-3;
  const east=(seenX===undefined)?true:seenX>=12;
  const cands=east?[[16,y],[14,y],[17,y],[9,y],[12,y]]:[[9,y],[11,y],[8,y],[16,y],[12,y]];
  return cands.filter(c=>free(map,c[0],c[1]));
}

function decide(state){
  if(!M||state.tick<M.tick)M={tick:-1,seen:null,blocked:new Map(),lastPos:null,lastMove:'stay',
    foeFire:-99,myShot:null,pull:0,hold:0,lastIntent:'hold',goal:null,trail:[],
    commitUntil:0,siegeUntil:0,cycleEnd:0};
  M.tick=state.tick;
  const map=state.map,me=state.self,eb=state.enemyBase,base=state.base;
  const bases={mine:baseRect(base),foe:baseRect(eb)};
  const foe=state.radar.tanks[0]||null;
  const invader=(state.baseRadar&&state.baseRadar.tanks[0])||null;
  if(foe)M.seen={x:foe.x,y:foe.y,dir:foe.dir,t:state.tick};
  else if(invader)M.seen={x:invader.x,y:invader.y,dir:invader.dir,t:state.tick};

  // 己弹航迹：记录开火那拍的 muzzle+dir，后续每拍前推 3 格（撞毁为止）。
  if(M.myShot){
    const s=M.myShot,d=DD[s.dir];let x=s.x,y=s.y,alive=true;
    for(let k=0;k<3&&alive;k++){
      x+=d[0];y+=d[1];
      if(x<0||y<0||x>25||y>25)alive=false;
      else{const t=map[y][x];if(t===2||t===1||t===5)alive=false;}
      if(alive)s.cells.add(x+','+y);
    }
    if(alive){s.x=x;s.y=y;}else M.myShot=null;
  }
  const rawBullets=(state.radar.bullets||[]).concat(state.baseRadar?state.baseRadar.bullets:[]);
  const seenKey=new Set(),threats=[];
  let foeBulletAlive=false;
  for(const b of rawBullets){
    const k=b.x+','+b.y+','+b.dir;
    if(seenKey.has(k))continue;
    seenKey.add(k);
    // 只剔除与我弹当前弹头相邻的条目；同线反向/远端敌弹不能误剔。
    if(M.myShot&&M.myShot.dir===b.dir
      &&Math.abs(b.x-M.myShot.x)<=1&&Math.abs(b.y-M.myShot.y)<=1)continue;
    threats.push(b);foeBulletAlive=true;
  }
  // 枪口焰定位：每颗可见敌弹都刷新幽灵位（竖射弹→敌列 x 精确；横射弹→敌行 y 精确）。
  // 新弹（首次入雷达）估算开火时刻 → 装填模型。
  if(!M.bulletSeen)M.bulletSeen=new Set();
  let freshest=null;
  for(const b of threats){
    const k=b.x+','+b.y+','+b.dir;
    const vert=b.dir===0||b.dir===2;
    let gx=b.x-DD[b.dir][0]*5,gy=b.y-DD[b.dir][1]*5;
    gx=Math.max(0,Math.min(24,gx));gy=Math.max(0,Math.min(24,gy));
    freshest={x:vert?b.x:gx,y:vert?gy:b.y,t:state.tick,dir:b.dir};
    if(M.bulletSeen.has(k))continue;
    M.bulletSeen.add(k);
    if(M.bulletSeen.size>60){const it=M.bulletSeen.values();M.bulletSeen.delete(it.next().value);}
    M.foeFire=state.tick-1;   // 入雷达弹多半刚出膛
  }
  if(freshest)M.ghost=freshest;
  if(foeBulletAlive)M.lastBullet=state.tick;
  const foeArmed=!foeBulletAlive&&(state.tick-M.foeFire>=6);

  // 受阻记录（疑似隐身敌）。
  if(M.lastPos&&me.x===M.lastPos.x&&me.y===M.lastPos.y&&M.lastMove!=='stay'){
    const d=DIRS.indexOf(M.lastMove);
    const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
    if(d>=0&&free(map,nx,ny))M.blocked.set(nx+','+ny,state.tick+40);
  }
  M.lastPos={x:me.x,y:me.y};
  for(const [k,v] of M.blocked)if(v<state.tick)M.blocked.delete(k);
  if(M.badGoal)for(const [k,v] of M.badGoal)if(v<state.tick)M.badGoal.delete(k);

  const out=(m,f,i)=>{M.lastMove=m;M.lastIntent=i;
    if(f&&me.fireCooldown<=0){ // 记录己弹轨迹用于剔除
      let mx,my;
      if(me.dir===0){mx=me.x;my=me.y-1;}else if(me.dir===1){mx=me.x+2;my=me.y;}
      else if(me.dir===2){mx=me.x;my=me.y+2;}else{mx=me.x-1;my=me.y;}
      M.myShot={x:mx,y:my,dir:me.dir,cells:new Set([mx+','+my])};
    }
    return{move:m,fire:!!f,intent:i};};
  if(me.respawnTicks>0)return out('stay',false,'hold');

  // 开火保护：只打敌基/敌车/砖，绝不打己基。
  const wantFire=(dir,tgt)=>{
    if(me.fireCooldown>0)return false;
    const r=shotResult(map,me,dir,tgt);
    return r.k==='foe'||r.k==='base'||r.k==='brick';
  };

  const protected_=me.invincibleTicks>0;
  // 1) 立即闪弹（顺带保持回击）。无敌期不闪（子弹打不中我）。
  if(!protected_&&dangerAt(map,threats,me.x,me.y,2)){
    const tgt=foe||invader;
    let best=null,bk=-1;
    for(let d=0;d<4;d++){
      const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
      if(!free(map,nx,ny)||(tgt&&overlaps(nx,ny,tgt)))continue;
      if(dangerAt(map,threats,nx,ny,2))continue;
      let s=0;
      if(tgt){if(canHit({x:nx,y:ny},tgt))s+=2;if(!canHitMe({x:nx,y:ny},tgt))s+=1;}
      if(s>bk){bk=s;best=d;}
    }
    const fireBack=tgt&&!tgt.invincibleTicks&&wantFire(me.dir,tgt);
    if(best!==null)return out(DIRS[best],fireBack,'retreat');
    if(foe&&!foe.invincibleTicks){const m2=canHit(me,foe);
      if(m2)return out(me.dir===m2.dir?'stay':DIRS[m2.dir],wantFire(me.dir,foe),'pursue');}
    return out('stay',fireBack,'retreat');
  }

  // 位置停滞 → 「攻城诱饵→强攻换命」周期：先无视敌去压其基地逼其出位，再互线强攻。
  M.trail.push(me.x+','+me.y);if(M.trail.length>14)M.trail.shift();
  const settled=M.trail.length>=14&&new Set(M.trail).size<=4;
  // 伪目标：真身 > 入侵者 > 枪口焰幽灵（草丛敌）。
  const ghost=!foe&&!invader&&M.ghost&&state.tick-M.ghost.t<=22
    ?{x:M.ghost.x,y:M.ghost.y}:null;
  function tgt0(){return foe||invader||ghost
    ||(M.seen&&state.tick-M.seen.t<=10?M.seen:null);}   // 雷达边缘抖出：用刚见过的位置继续打
  if(settled&&tgt0()&&state.tick>=(M.cycleEnd||0)){
    M.siegeUntil=state.tick+45;M.commitUntil=state.tick+85;M.cycleEnd=state.tick+85;
    M.trail.length=0;M.goal=null;
  }

  // 2) 交战微操。
  const tgt=tgt0();
  const defending=!!invader;   // 敌进我基雷达圈：回防作战，宁可换命不弃家
  const lockdown=defending||state.tick<(M.commitUntil||0);  // 硬锁：脱线也救不了就换命
  const bait=tgt&&!defending&&state.tick<(M.siegeUntil||0);
  const commit=lockdown||bait;
  if(ghost){ // 幽灵反击：敌弹证明弹道通 → 占其弹线 +1 列/行，朝来向扫射。
    const d=M.ghost.dir,vert=d===0||d===2;
    const dir=vert?(d===0?2:0):(ghost.x<me.x?3:1);
    const wantCol=vert?ghost.x+1:me.x, wantRow=vert?me.y:ghost.y+1;
    if((vert&&me.x===wantCol)||(!vert&&me.y===wantRow)){
      if(me.dir===dir){const r=shotResult(map,me,dir,null,bases);
        return out('stay',me.fireCooldown<=0&&r.k!=='ownbase','pursue');}
      return out(DIRS[dir],false,'pursue');
    }
    let best=null,bd=1e9;
    if(vert)for(let y=0;y<25;y++)if(free(map,wantCol,y)){const dd=Math.abs(wantCol-me.x)+Math.abs(y-me.y);if(dd<bd){bd=dd;best=[wantCol,y];}}
    else for(let x=0;x<25;x++)if(free(map,x,wantRow)){const dd=Math.abs(x-me.x)+Math.abs(wantRow-me.y);if(dd<bd){bd=dd;best=[x,wantRow];}}
    if(best){
      const p=pathStep(map,me.x,me.y,best[0],best[1],(x,y)=>(M.blocked.has(x+','+y)?6:0),'exact');
      if(p.dir>=0)return out(DIRS[p.dir],false,'pursue');
    }
    const p=pathStep(map,me.x,me.y,ghost.x,ghost.y,(x,y)=>(M.blocked.has(x+','+y)?6:0));
    if(p.dir>=0)return out(DIRS[p.dir],false,'pursue');
  }
  if(tgt){
    const inv=tgt.invincibleTicks>0;
    const mine=canHit(me,tgt),theirs=canHitMe(me,tgt);
    const facing=theirs&&theirs.dir===tgt.dir;
    const armed=foeArmed||!!invader;   // baseRadar 无法判断敌弹存量，按武装处理
    const killNow=mine&&!inv&&shotResult(map,me,mine.dir,tgt,bases).k==='foe';
    // 敌已朝向且武装 → 其弹线覆盖我时绝不能原地转向（先开火后移动=我必死），交给 2b 脱线。
    const inLiveLine=theirs&&facing&&armed
      &&shotResult(map,tgt,theirs.dir,me,bases).k==='foe';
    // 2a) 稳杀位：正对时先试抢 +1，否则开火。
    if(killNow){
      if(facing){
        for(const d of [0,1,2,3]){
          const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
          if(!free(map,nx,ny)||overlaps(nx,ny,tgt)||dangerAt(map,threats,nx,ny,2))continue;
          const rev=theirs.vert?(nx===tgt.x+1):(ny===tgt.y+1);
          if(rev){const after=canHitMe({x:nx,y:ny},tgt);
            if(!after||after.dir!==tgt.dir)return out(DIRS[d],false,'flank');}
        }
      }
      // 转向沿轴移动仍保持对齐；原地转向则下拍开火。
      if(me.dir===mine.dir)return out('stay',true,'pursue');   // 已瞄准：同拍火拼，至少换命
      if(!inLiveLine)return out(DIRS[mine.dir],false,'pursue'); // 需转向且在敌弹线内=送死
    }
    // 代价/目标谓词（2b/2c 共用）
    const costFn=(x,y)=>{
      let c=0;
      if(M.blocked.has(x+','+y))c+=6;
      if(theirs&&armed){
        const rel=canHitMe({x,y},tgt);
        if(rel)c+=rel.dir===tgt.dir?40:(inInstantZone(x,y,tgt)?24:4);
      }
      if(dangerAt(map,threats,x,y,2))c+=20;
      return c;
    };
    const wallFn=(x,y)=>overlaps(x,y,tgt);   // 敌占格物理不可穿
    const costFn2=costFn;
    const killCell=(p,t)=>{const m2=canHit(p,t);
      return m2&&!canHitMe(p,t)&&shotResult(map,p,m2.dir,t,bases).k==='foe';};
    const tradeCell=(p,t)=>{const m2=canHit(p,t),th=canHitMe(p,t);
      return m2&&th&&th.dir!==t.dir&&shotResult(map,p,m2.dir,t,bases).k==='foe';};
    const mutual=(p,t)=>{const m2=canHit(p,t);
      return m2&&canHitMe(p,t)&&shotResult(map,p,m2.dir,t,bases).k==='foe';};
    // 2b) 敌有效弹线覆盖我（弹道真到=我方格）：
    //    - 未朝向且有在途目标 → 继续走计划（目标本身多带出弹线/成杀位）；赌其不转向。
    //    - 已朝向（或无路可进）→ 本拍脱线 + 开火换命。
    if(theirs&&armed&&!protected_&&(!commit||(facing&&!lockdown))){
      const eff=shotResult(map,tgt,theirs.dir,me,bases).k==='foe';
      if(eff){
        const fireBack=(mine&&me.dir===mine.dir&&!inv&&shotResult(map,me,mine.dir,tgt,bases).k==='foe')
          ||wantFire(me.dir,tgt);
        if(!facing&&M.goal&&state.tick<M.goal.until
          &&free(map,M.goal.x,M.goal.y)&&!overlaps(M.goal.x,M.goal.y,tgt)){
          const g={x:M.goal.x,y:M.goal.y};
          if(killCell(g,tgt)||tradeCell(g,tgt)||(defending&&mutual(g,tgt))){
            const p=pathStep(map,me.x,me.y,g.x,g.y,costFn,'exact',wallFn);
            if(p.dir>=0){
              const nx=me.x+DD[p.dir][0],ny=me.y+DD[p.dir][1];
              if(!dangerAt(map,threats,nx,ny,2))return out(DIRS[p.dir],false,'pursue');
            }
          }
          M.goal=null;
        }
        let esc=null,escS=-1;
        for(const d of [0,1,2,3]){
          const nx=me.x+DD[d][0],ny=me.y+DD[d][1];
          if(!free(map,nx,ny)||overlaps(nx,ny,tgt)||dangerAt(map,threats,nx,ny,2))continue;
          const p={x:nx,y:ny},rel=canHitMe(p,tgt);
          const safe=!rel||shotResult(map,tgt,rel.dir,p,bases).k!=='foe';
          const s=(safe?4:0)+(!rel?2:0)+(canHit(p,tgt)?2:0);
          if(s>escS){escS=s;esc=d;}
        }
        if(esc!==null)return out(DIRS[esc],fireBack,'flank');
        return out('stay',fireBack,'retreat');
      }
    }
    if(!bait){
    // 2c) 目标位链：+1 单向 kill cell → 敌未朝我的互线 trade cell → 预判拦截位 → 强贴(commit)。
    const gscore=(gx,gy)=>Math.abs(gx-me.x)+Math.abs(gy-me.y)+costFn(gx,gy);
    let goal=null,bd=1e9;
    const qualifies=(p)=>killCell(p,tgt)||tradeCell(p,tgt)||(defending&&mutual(p,tgt));
    // 目标滞回：旧目标仍有效则继续，避免等距目标间振荡。
    if(M.goal&&state.tick<M.goal.until){
      const g={x:M.goal.x,y:M.goal.y};
      if(free(map,g.x,g.y)&&!overlaps(g.x,g.y,tgt)&&qualifies(g)
        &&!dangerAt(map,threats,g.x,g.y,2))goal=[g.x,g.y];
      else M.goal=null;
    }
    if(!goal){
      const scan=(t,fn)=>{
        for(let gy=Math.max(0,t.y-6);gy<=Math.min(24,t.y+6);gy++)
          for(let gx=Math.max(0,t.x-6);gx<=Math.min(24,t.x+6);gx++){
            const k=gx+','+gy;
            if(M.badGoal&&M.badGoal.has(k))continue;
            if(!free(map,gx,gy)||overlaps(gx,gy,tgt)||dangerAt(map,threats,gx,gy,2))continue;
            const p={x:gx,y:gy};
            if(!fn(p,t))continue;
            const d=gscore(gx,gy);if(d<bd){bd=d;goal=[gx,gy];}
          }};
      scan(tgt,killCell);
      if(!goal&&tgt.dir!==undefined){ // 预判拦截：敌朝某向行进，去其前方 +1 位埋伏。
        const pr={x:Math.max(0,Math.min(24,tgt.x+DD[tgt.dir][0]*3)),
                  y:Math.max(0,Math.min(24,tgt.y+DD[tgt.dir][1]*3))};
        scan(pr,killCell);
      }
      if(!goal)scan(tgt,tradeCell);
      if(!goal&&commit)scan(tgt,mutual);
      if(goal)M.goal={x:goal[0],y:goal[1],until:state.tick+8};
    }
    // 可达性校验：路径不通的目标拉黑重扫，防止「选中最优却走不到」的空转。
    for(let tries=0;goal&&tries<4;tries++){
      const p=pathStep(map,me.x,me.y,goal[0],goal[1],costFn,'exact',wallFn);
      if(p.dir>=0){M.hold=0;return out(DIRS[p.dir],false,'pursue');}
      (M.badGoal=M.badGoal||new Map()).set(goal[0]+','+goal[1],state.tick+60);
      M.goal=null;goal=null;bd=1e9;
      for(let gy=0;gy<25;gy++)for(let gx=0;gx<25;gx++){
        const k=gx+','+gy;
        if(M.badGoal.has(k))continue;
        if(!free(map,gx,gy)||overlaps(gx,gy,tgt)||dangerAt(map,threats,gx,gy,2))continue;
        const pp={x:gx,y:gy};
        if(!killCell(pp,tgt)&&!tradeCell(pp,tgt)&&!(defending&&mutual(pp,tgt)))continue;
        const d=gscore(gx,gy);if(d<bd){bd=d;goal=[gx,gy];}
      }
      if(goal)M.goal={x:goal[0],y:goal[1],until:state.tick+8};
    }
    // 无目标位或路径失败：直接逼近；commit 时无视瞬杀区。
    {
      const p=pathStep(map,me.x,me.y,tgt.x,tgt.y,
        commit?(x,y)=>(M.blocked.has(x+','+y)?6:0):costFn,'near',wallFn);
      if(p.dir>=0){
        const nx=me.x+DD[p.dir][0],ny=me.y+DD[p.dir][1];
        if(!commit&&armed&&inInstantZone(nx,ny,tgt)&&!canHit({x:nx,y:ny},tgt))
          return out('stay',wantFire(me.dir,tgt),'hold');
        return out(DIRS[p.dir],false,defending?'defend':'pursue');
      }
    }
    // 远距对峙：往其 +1 列/行走（全图单向位）。
    const dx=tgt.x-me.x,dy=tgt.y-me.y;
    const mv=Math.abs(dx)>Math.abs(dy)?(dx>0?1:3):(dy>0?2:0);
    const nx=me.x+DD[mv][0],ny=me.y+DD[mv][1];
    if(free(map,nx,ny)&&!overlaps(nx,ny,tgt))return out(DIRS[mv],false,'pursue');
    const alt=Math.abs(dx)>Math.abs(dy)?(dy>0?2:0):(dx>0?1:3);
    const ax=me.x+DD[alt][0],ay=me.y+DD[alt][1];
    if(free(map,ax,ay)&&!overlaps(ax,ay,tgt))return out(DIRS[alt],false,'pursue');
    return out('stay',wantFire(me.dir,tgt),'hold');
    }
  }

  // 3) 回防：基地受损、或敌最后目击在我半场且已失踪、或敌存活但长期未见。
  const foeAlive=(state.enemy?state.enemy.respawnTicks:0)<=0;
  const seenInbound=M.seen&&state.tick-M.seen.t<=50&&((base.y<13)?M.seen.y<=13:M.seen.y>=12);
  if(base.hp<base.maxHp)M.pull=Math.max(M.pull,140);
  else if(seenInbound)M.pull=Math.max(M.pull,60);
  else if(M.pull>0)M.pull--;
  if(M.pull>0&&foeAlive&&!foe&&!invader){
    const spots=defendSpots(map,base,M.seen?M.seen.x:undefined);
    if(spots.length){
      const c=spots[0];
      const p=pathStep(map,me.x,me.y,c[0],c[1],(x,y)=>M.blocked.has(x+','+y)?6:0,'on');
      if(p.dir>=0&&p.dir!==-2)return out(DIRS[p.dir],false,'defend');
      if(p.dir===-2)return out('stay',false,'defend'); // 已在锚点
    }
  }

  // 4) 攻城：命中列无钢 → 护盾窗开火；否则去口袋位；顺带可拆砖。
  {
    const hb=canHit(me,eb);
    if(hb){
      const r=shotResult(map,me,hb.dir,null,bases);
      if(r.k==='base'){
        if(me.dir===hb.dir)return out('stay',me.fireCooldown<=0&&eb.shieldTicks<=2,'siege');
        return out(DIRS[hb.dir],false,'siege');
      }
      if(r.k==='brick'&&me.dir===hb.dir)return out('stay',me.fireCooldown<=0,'siege');
    }
    const spots=siegeSpots(map,eb);
    let best=null,bd=1e9;
    for(const [x,y] of spots){const d=Math.abs(x-me.x)+Math.abs(y-me.y);if(d<bd){bd=d;best=[x,y];}}
    const costFn=(x,y)=>M.blocked.has(x+','+y)?6:0;
    if(best){
      const p=pathStep(map,me.x,me.y,best[0],best[1],costFn,'exact');
      if(p.dir>=0)return out(DIRS[p.dir],false,'advance');
    }
    // 去敌基前院带入口侧。
    const wy=eb.y<13?3:22,wx=me.x<13?5:20;
    const p=pathStep(map,me.x,me.y,wx,wy,costFn);
    if(p.dir>=0)return out(DIRS[p.dir],false,'advance');
    // 追击最后目击点。
    if(M.seen&&state.tick-M.seen.t<=80){
      const q=pathStep(map,me.x,me.y,M.seen.x,M.seen.y,costFn);
      if(q.dir>=0)return out(DIRS[q.dir],false,'pursue');
    }
    return out('stay',false,'hold');
  }
}

