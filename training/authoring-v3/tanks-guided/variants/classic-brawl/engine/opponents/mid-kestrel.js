// 经典四人坦克乱斗（2.6.0）公开陪练 · 中位线 · 雷霆手（车道预判与封锁出枪）
var KESTREL=(function(){
var DX=[0,1,0,-1],DY=[-1,0,1,0],MN=['up','right','down','left'];
var T=new Uint8Array(676),PASS=new Uint8Array(625),GRASS=new Uint8Array(625);
var M=null;
var ZC={sig:-1,zone:{},post:null};
var P0={costHit2:1.6,costHit1:4.8,costHit0:9,nrW:0.85,gainCost:0.18,gainLow:0.25,gainThr:0.12,lam:0.22,edgeDang:3.5,readyB:0.2,resp0:0.75,trapK:14,
  supRapid:-8,supRepair:-9,supRepair1:-18,postOpen:0.7,postGrass:1.2,postRing:5,postRingW:0.45,mobW:0.15,histPen:0.06,pf:1.0,farHit:0.15,leadCons:1.3,leadDelta:3,pf0:0.8,pfRate:0.1};
var P=P0;

function newMem(){
  return {last:-1,lives:3,en:{},mine:[],bl:[],ebs:[],lastMv:4,fired:null,hist:[],hpPrev:2,hitT:-99,tgt:'',lastFireT:-99};
}
function bodyOK(x,y){return x>=0&&y>=0&&x<=24&&y<=24&&PASS[y*25+x]===1;}
function ov(ax,ay,bx,by){return ax<bx+2&&ax+2>bx&&ay<by+2&&ay+2>by;}
function cov(bx,by,cx,cy){return cx>=bx&&cx<=bx+1&&cy>=by&&cy<=by+1;}
function mzx(x,d){return d===1?x+2:d===3?x-1:x;}
function mzy(y,d){return d===2?y+2:d===0?y-1:y;}
function zoneAt(t){var m=t<200?0:Math.min(9,2+Math.floor((t-200)/50));return{min:m,max:25-m};}
function inZ(x,y,z){return x>=z.min&&y>=z.min&&x+1<=z.max&&y+1<=z.max;}
function nextShrink(t){if(t<200)return 200;var k=Math.floor((t-200)/50);return 2+k>=9?-1:200+(k+1)*50;}
function cheb(ax,ay,bx,by){return Math.max(Math.abs(ax-bx),Math.abs(ay-by));}
function cellAt(x,y){return(x<0||y<0||x>25||y>25)?2:T[y*26+x];}

// 从炮口起沿 d 取至多 n 格（遇砖/钢/界外停），写入 out，返回格数
function lane(x,y,d,n,out){
  var cx=mzx(x,d),cy=mzy(y,d),k=0;
  while(k<n){
    if(cx<0||cy<0||cx>25||cy>25)break;
    var c=T[cy*26+cx];if(c===1||c===2)break;
    out[2*k]=cx;out[2*k+1]=cy;k++;cx+=DX[d];cy+=DY[d];
  }
  return k;
}
var LA=new Int8Array(40),LB=new Int8Array(40);

// 车道在“2×2 占位”上的映射：lo..hi 号车道格被覆盖的所有占位置 1（遇其他车身停）
function laneMap(x,y,d,lo,hi,blockers,skip,out){
  var n=lane(x,y,d,hi+1,LA);
  for(var k=0;k<n;k++){
    var cx=LA[2*k],cy=LA[2*k+1],stop=false;
    for(var j=0;j<blockers.length;j++){var o=blockers[j];if(o!==skip&&cov(o.x,o.y,cx,cy)){stop=true;break;}}
    if(k>=lo){
      for(var bx=cx-1;bx<=cx;bx++)for(var by=cy-1;by<=cy;by++)if(bx>=0&&by>=0&&bx<=24&&by<=24)out[by*25+bx]=1;
    }
    if(stop)break;
  }
}

function advance(b){
  for(var i=0;i<3;i++){
    var nx=b.x+DX[b.dir],ny=b.y+DY[b.dir];
    if(nx<0||ny<0||nx>25||ny>25)return false;
    var c=T[ny*26+nx];if(c===1||c===2)return false;
    b.x=nx;b.y=ny;
  }
  return true;
}
function terrSig(){var h=0;for(var i=0;i<676;i++)if(T[i]===1)h=(h*31+i+1)|0;return h;}

// ---------------------------------------------------------------- 记忆更新
function ingest(s){
  var me=s.self,t=s.tick,y,x,i,j;
  me.inv=me.invincibleTicks;me.hurt=me.hurtTicks;me.rapid=me.rapidTicks;
  for(y=0;y<26;y++)for(x=0;x<26;x++)T[y*26+x]=s.map[y][x];
  for(y=0;y<25;y++)for(x=0;x<25;x++){
    var a=T[y*26+x],b=T[y*26+x+1],c=T[(y+1)*26+x],d=T[(y+1)*26+x+1];
    PASS[y*25+x]=((a===0||a===4)&&(b===0||b===4)&&(c===0||c===4)&&(d===0||d===4))?1:0;
    GRASS[y*25+x]=(a===4||b===4||c===4||d===4)?1:0;
  }
  var sg=terrSig();if(sg!==ZC.sig)ZC={sig:sg,zone:{},post:null};
  if(!M||t<M.last||t===0)M=newMem();
  else if(t-M.last>1||me.lives<M.lives){M.mine=[];M.bl=[];M.fired=null;M.hist=[];M.tgt='';for(var kk in M.en){M.en[kk].seenT=-99;}}
  M.lives=me.lives;
  // 自己的子弹
  var mine=[];
  for(i=0;i<M.mine.length;i++){var b0=M.mine[i];if(advance(b0)){
    var inR=cheb(me.x,me.y,b0.x,b0.y)<=6,seen=false;
    if(inR){for(j=0;j<s.radar.bullets.length;j++){var rb=s.radar.bullets[j];if(rb.x===b0.x&&rb.y===b0.y&&rb.dir===b0.dir){seen=true;break;}}}
    if(!inR||seen)mine.push(b0);
  }}
  M.mine=mine;
  if(M.fired){
    var expect=M.fired.rapid?3:5;
    if(me.fireCooldown>=expect){var f0=M.fired;var nb={x:f0.x,y:f0.y,dir:f0.dir};if(advance(nb))M.mine.push(nb);M.lastFireT=t-1;}
    M.fired=null;
  }
  // 敌方子弹 = 雷达子弹 − 自己的
  var ebs=[];
  for(i=0;i<s.radar.bullets.length;i++){
    var rb2=s.radar.bullets[i],own=false;
    for(j=0;j<M.mine.length;j++)if(M.mine[j].x===rb2.x&&M.mine[j].y===rb2.y&&M.mine[j].dir===rb2.dir){own=true;break;}
    if(!own)ebs.push({x:rb2.x,y:rb2.y,dir:rb2.dir});
  }
  // 新出现的子弹 → 推断开火者
  var prev=M.bl,unm=[];
  for(i=0;i<ebs.length;i++){
    var hit=false;
    for(j=0;j<prev.length;j++)if(prev[j].x===ebs[i].x&&prev[j].y===ebs[i].y&&prev[j].dir===ebs[i].dir){hit=true;break;}
    if(!hit)unm.push(ebs[i]);
  }
  for(i=0;i<unm.length;i++){
    var ub=unm[i];
    for(var id in M.en){
      var r=M.en[id];if(r.seenT!==t-1)continue;
      var q={x:mzx(r.x,r.dir),y:mzy(r.y,r.dir),dir:r.dir};
      if(q.dir!==ub.dir)continue;
      if(advance(q)&&q.x===ub.x&&q.y===ub.y){r.lastShot=t-1;r.shots=(r.shots||0)+1;break;}
    }
  }
  // 对准我时的开火率学习
  var hpDropped=me.hp<M.hpPrev,aligned=[];
  for(var id2 in M.en)if(M.en[id2].alignT===t-1&&M.en[id2].seenT===t-1)aligned.push(M.en[id2]);
  for(i=0;i<aligned.length;i++){
    var ar=aligned[i];if(ar.alignReady<0.5)continue;
    var obs=(ar.lastShot===t-1)||(hpDropped&&aligned.length===1)?1:0;
    ar.pfl=ar.pfl*(1-P.pfRate)+obs*P.pfRate;ar.pfn++;
  }
  M.bl=[];
  for(i=0;i<ebs.length;i++){var pb={x:ebs[i].x,y:ebs[i].y,dir:ebs[i].dir};if(advance(pb))M.bl.push(pb);}
  M.ebs=ebs;
  // 敌方车辆
  var seen2={};
  for(i=0;i<s.radar.tanks.length;i++){
    var e=s.radar.tanks[i];seen2[e.id]=1;
    var r2=M.en[e.id];
    if(!r2){r2=M.en[e.id]={id:e.id,p:[.175,.175,.175,.175,.3],resp:P.resp0,respN:0,pfl:P.pf0,pfn:0,alignT:-9,alignReady:0,lastShot:-99,shots:0,seenT:-99,x:e.x,y:e.y,dir:e.dir,still:0,mv:-1,pu:null,hadSafe:false};}
    if(r2.seenT===t-1){
      var ddx=e.x-r2.x,ddy=e.y-r2.y,mv=4;
      if(ddx||ddy)mv=ddx>0?1:ddx<0?3:ddy>0?2:0;else if(e.dir!==r2.dir)mv=e.dir;
      r2.mv=mv;r2.still=mv===4?r2.still+1:0;
      for(var k2=0;k2<5;k2++)r2.p[k2]=r2.p[k2]*.88+(k2===mv?.12:0);
      // 躲闪响应度学习：上拍它所在位置危险且存在安全选项，这拍它是否去了安全位置
      if(r2.pu&&r2.hadSafe&&r2.pu[r2.y*25+r2.x]){
        var dodged=!r2.pu[e.y*25+e.x];
        r2.resp=r2.resp*0.85+(dodged?0.15:0);r2.respN++;
      }
    }else{r2.mv=-1;r2.still=0;}
    r2.x=e.x;r2.y=e.y;r2.dir=e.dir;r2.hp=e.hp;r2.maxHp=e.maxHp;r2.inv=e.invincibleTicks;r2.hurt=e.hurtTicks;r2.rapid=e.rapidTicks;r2.seenT=t;
  }
  return seen2;
}

function readyProb(e,t){
  var cd=(e.rapid>1)?4:6,dt=t-e.lastShot;
  if(dt<cd)return dt<=1?0.04:0.12;
  return 0.85;
}
// 我（占位 px,py）是否被敌车 e 看见：草丛里 3~6 格隐藏；开火后 8 拍暴露；雷达脉冲
function seenBy(e,t,px,py,exposed){
  if(t>=500||(t>=450&&t<470))return true;
  if(exposed)return true;
  var c=cheb(e.x,e.y,px,py);
  if(c>6)return false;
  if(c<=2)return true;
  return !GRASS[py*25+px];
}

// ---------------------------------------------------------------- 路径场（多源 Dijkstra）
var HP_I=new Int32Array(8192),HP_C=new Float64Array(8192),hn=0;
function hpush(i,c){var k=hn++;while(k>0){var p=(k-1)>>1;if(HP_C[p]<=c)break;HP_C[k]=HP_C[p];HP_I[k]=HP_I[p];k=p;}HP_C[k]=c;HP_I[k]=i;}
function hpop(){var ri=HP_I[0];hn--;if(hn>0){var c=HP_C[hn],i=HP_I[hn],k=0;for(;;){var l=2*k+1;if(l>=hn)break;var r=l+1;if(r<hn&&HP_C[r]<HP_C[l])l=r;if(HP_C[l]>=c)break;HP_C[k]=HP_C[l];HP_I[k]=HP_I[l];k=l;}HP_C[k]=c;HP_I[k]=i;}return ri;}
function field(goalCost,edge,blocked){
  var U=new Float64Array(625);hn=0;
  for(var i=0;i<625;i++){U[i]=goalCost[i];if(goalCost[i]<1e8)hpush(i,goalCost[i]);}
  while(hn>0){
    var cc=HP_C[0],ci=hpop();
    if(cc>U[ci])continue;
    var cx=ci%25,cy=(ci/25)|0;
    for(var d=0;d<4;d++){
      var nx=cx+DX[d],ny=cy+DY[d];
      if(!bodyOK(nx,ny))continue;
      var ni=ny*25+nx;if(blocked&&blocked[ni])continue;
      var nc=cc+1+edge[ni];
      if(nc<U[ni]){U[ni]=nc;hpush(ni,nc);}
    }
  }
  return U;
}
function bfsZone(z){
  var D=new Int16Array(625).fill(999),q=new Int16Array(625),h=0,tl=0;
  for(var y=0;y<25;y++)for(var x=0;x<25;x++)if(bodyOK(x,y)&&inZ(x,y,z)){D[y*25+x]=0;q[tl++]=y*25+x;}
  while(h<tl){
    var ci=q[h++],cx=ci%25,cy=(ci/25)|0;
    for(var d=0;d<4;d++){var nx=cx+DX[d],ny=cy+DY[d];if(!bodyOK(nx,ny))continue;var ni=ny*25+nx;if(D[ni]>D[ci]+1){D[ni]=D[ci]+1;q[tl++]=ni;}}
  }
  return D;
}
function bfsZoneC(z){if(!ZC.zone[z.min])ZC.zone[z.min]=bfsZone(z);return ZC.zone[z.min];}

// ---------------------------------------------------------------- 敌方行动模型
// 5 个本拍行动假设（姿态+概率）；对手倾向避开“已知威胁”格，强度取学习到的响应度
function modelEnemy(e,ens,unsafe){
  var base=[],sum=0,k,w=e.p;
  for(k=0;k<5;k++){var v=w[k];if(e.mv===k&&k<4)v*=1.7;base.push(v);sum+=v;}
  var poses=[];
  for(k=0;k<5;k++){
    var x=e.x,y=e.y,d=e.dir;
    if(k<4){d=k;var nx=e.x+DX[k],ny=e.y+DY[k];
      if(bodyOK(nx,ny)){var blk=false;for(var i=0;i<ens.length;i++){var o=ens[i];if(o!==e&&ov(nx,ny,o.x,o.y)){blk=true;break;}}if(!blk){x=nx;y=ny;}}}
    poses.push({x:x,y:y,dir:d,w0:base[k]/sum,unsafe:unsafe[y*25+x]>0});
  }
  var safeSum=0,anySafe=false;
  for(k=0;k<5;k++)if(!poses[k].unsafe){safeSum+=poses[k].w0;anySafe=true;}
  var r=e.resp;
  for(k=0;k<5;k++){
    var p=poses[k],dodge=anySafe?(p.unsafe?0:p.w0/safeSum):p.w0;
    p.w=(1-r)*p.w0+r*dodge;
  }
  e.hadSafeNow=anySafe;
  return poses;
}

// ---------------------------------------------------------------- 决策主体
function think(s){
  var me=s.self,t=s.tick,seenNow=ingest(s);
  var sc=s.scoreboard,mySc=null,i,j,k;
  for(i=0;i<sc.length;i++)if(sc[i].id===me.id)mySc=sc[i];
  var ens=[],gh=[];
  for(var id in M.en){
    var r=M.en[id],oo=null;
    for(i=0;i<s.opponents.length;i++)if(s.opponents[i].id===id)oo=s.opponents[i];
    if(!oo||oo.lives<=0||oo.respawnTicks>0||oo.status!=='active'){r.seenT=-99;continue;}
    r.pts=oo.points;r.lives=oo.lives;
    if(seenNow[id])ens.push(r);else if(t-r.seenT<=10&&r.seenT>=0)gh.push(r);
  }
  if(me.hp<M.hpPrev)M.hitT=t;M.hpPrev=me.hp;
  var z0=zoneAt(t),S=nextShrink(t),Td=t<200?-1:(t%10===0?t:t+10-t%10);
  var canFire=me.fireCooldown===0&&M.mine.length<2;
  var vulnBase=me.hurt-1<=0;
  var aversion=me.hp===1?2.0:1.0;
  if(s.__p){P={};for(var pk in P0)P[pk]=s.__p[pk]!==undefined?s.__p[pk]:P0[pk];}else P=P0;
  var lead=0;
  if(mySc){var topO=-99;for(i=0;i<sc.length;i++)if(sc[i].id!==me.id&&sc[i].lives>0&&sc[i].status==='active'&&sc[i].points>topO)topO=sc[i].points;if(topO>-99)lead=mySc.points-topO;}
  var late=t>=420,cons=1;
  if(late&&lead>=P.leadDelta)cons=P.leadCons;else if(late&&lead<=-P.leadDelta)cons=1/P.leadCons;
  var costHit=(me.hp>=2?P.costHit2:(me.lives>1?P.costHit1:P.costHit0))*aversion*cons;
  var DBG=!!s.__dbg,dbgRows=[];
  var exposedNow=t-M.lastFireT<=8;

  // ---- 来袭子弹路径（本拍 idx0..3 必中；idx4..6 下一拍）
  var bulNow=new Uint8Array(625),bulNext=new Uint8Array(625);
  for(i=0;i<M.ebs.length;i++){
    var b=M.ebs[i],px=b.x,py=b.y;
    for(k=0;k<=6;k++){
      if(px<0||py<0||px>25||py>25)break;
      var tc=T[py*26+px];if(tc===1||tc===2)break;
      var arr=k<=3?bulNow:bulNext;
      for(var bx=px-1;bx<=px;bx++)for(var by=py-1;by<=py;by++)if(bx>=0&&by>=0&&bx<=24&&by<=24)arr[by*25+bx]=1;
      px+=DX[b.dir];py+=DY[b.dir];
    }
  }

  // ---- 我方射线（行动前姿态，遇敌车身停）
  var myInst=new Float32Array(625);
  laneMap(me.x,me.y,me.dir,0,3,ens,null,myInst);
  // ---- 敌方本拍射线
  var curInst=[];
  for(i=0;i<ens.length;i++){
    var im=new Float32Array(625);
    laneMap(ens[i].x,ens[i].y,ens[i].dir,0,3,ens,ens[i],im);
    curInst.push(im);
  }
  // ---- 每名敌车的“危险格” = 我方射线(若它看得见我) + 其他敌车射线 + 子弹
  var models=[];
  for(i=0;i<ens.length;i++){
    var e=ens[i];
    var other=new Float32Array(625);
    for(j=0;j<625;j++)other[j]=bulNow[j];
    for(var q2=0;q2<ens.length;q2++)if(q2!==i)for(j=0;j<625;j++)if(curInst[q2][j])other[j]=1;
    e.puOther=other;
    var unsafe=new Float32Array(625);
    for(j=0;j<625;j++)unsafe[j]=other[j];
    var sees=seenBy(e,t,me.x,me.y,exposedNow);
    if(sees)for(j=0;j<625;j++)if(myInst[j])unsafe[j]=1;
    e.pu=unsafe;
    var poses=modelEnemy(e,ens,unsafe);
    e.hadSafe=e.hadSafeNow;
    for(k=0;k<5;k++){
      var po=poses[k],lm=new Float32Array(625);
      laneMap(po.x,po.y,po.dir,0,3,ens,e,lm);
      po.lm=lm;
    }
    models.push(poses);
  }
  // ---- 第二遍：敌方射线考虑“前方挡弹者本拍可能让开”（概率射线）
  function coverProb(skipIdx,cx,cy){
    var none=1;
    for(var q6=0;q6<ens.length;q6++){
      if(q6===skipIdx)continue;
      var pc=0,mm=models[q6];
      for(var k6=0;k6<5;k6++)if(cov(mm[k6].x,mm[k6].y,cx,cy))pc+=mm[k6].w;
      none*=1-Math.min(1,pc);
    }
    return 1-none;
  }
  var curProb=[];
  for(i=0;i<ens.length;i++){
    var pm=new Float32Array(625),nlp=lane(ens[i].x,ens[i].y,ens[i].dir,4,LA),reach=1;
    for(k=0;k<nlp;k++){
      var lcx=LA[2*k],lcy=LA[2*k+1];
      for(var bx3=lcx-1;bx3<=lcx;bx3++)for(var by3=lcy-1;by3<=lcy;by3++)if(bx3>=0&&by3>=0&&bx3<=24&&by3<=24&&pm[by3*25+bx3]<reach)pm[by3*25+bx3]=reach;
      reach*=1-coverProb(i,lcx,lcy);
    }
    curProb.push(pm);
  }
  var myCellNow=me.y*25+me.x;
  for(i=0;i<ens.length;i++){ens[i].alignT=curProb[i][myCellNow]>0.5?t:-9;ens[i].alignReady=readyProb(ens[i],t);}
  // ---- 看不见的近期敌车（幽灵）：保留其射线，置信度随时间衰减
  var ghMaps=[],ghCf=[];
  for(i=0;i<gh.length;i++){
    var g=gh[i],gm=new Float32Array(625);
    laneMap(g.x,g.y,g.dir,0,3,ens,null,gm);
    ghMaps.push(gm);ghCf.push(Math.max(0,1-(t-g.seenT)/8)*0.35);
  }
  // ---- 危险场：当前射线（用于路径代价）
  var dang=new Float32Array(625);
  for(i=0;i<ens.length;i++){var pf0=readyProb(ens[i],t)*ens[i].pfl*P.pf;for(j=0;j<625;j++)if(curProb[i][j]>0)dang[j]+=pf0*curProb[i][j];}
  for(i=0;i<gh.length;i++)for(j=0;j<625;j++)if(ghMaps[i][j])dang[j]+=ghCf[i];

  // ---- 目标选择
  var tgt=null,tbest=-1e9;
  for(i=0;i<ens.length;i++){
    var q=ens[i];
    var dist=cheb(me.x,me.y,q.x,q.y);
    var v=1+(q.hp===1?2:0)+(q.pts!==undefined&&mySc&&q.pts>mySc.points?0.4:0);
    var u=v*7-dist-(q.inv>0?q.inv*0.6:0)-(q.hurt>0?q.hurt*0.4:0)+(q.id===M.tgt?3:0);
    if(u>tbest){tbest=u;tgt=q;}
  }
  if(tgt)M.tgt=tgt.id;

  // ---- 路径目标场
  var G=new Float64Array(625).fill(1e9),edge=new Float64Array(625);
  for(i=0;i<625;i++)edge[i]=dang[i]*P.edgeDang*aversion;
  var blocked=new Uint8Array(625);
  for(i=0;i<ens.length;i++){var eb=ens[i];for(var yy=eb.y-1;yy<=eb.y+1;yy++)for(var xx=eb.x-1;xx<=eb.x+1;xx++)if(bodyOK(xx,yy))blocked[yy*25+xx]=1;}
  var zt=(S>0&&S-t<=20)?zoneAt(S):z0;
  var zdFut=bfsZoneC(zoneAt(S>0?S:t));
  for(i=0;i<625;i++){if(!inZ(i%25,(i/25)|0,zt))edge[i]+=2.5;}
  if(!ZC.post){
    ZC.post=new Float64Array(625).fill(1e9);
    for(var y=0;y<25;y++)for(var x=0;x<25;x++){
      if(!bodyOK(x,y))continue;
      var open=0;for(var d=0;d<4;d++){var nl=lane(x,y,d,8,LB);if(nl>=7)open++;}
      ZC.post[y*25+x]=open*P.postOpen-(GRASS[y*25+x]?P.postGrass:0);
    }
  }
  for(y=0;y<25;y++)for(x=0;x<25;x++){
    var ii=y*25+x;if(ZC.post[ii]>1e8||!inZ(x,y,zt))continue;
    var dc=cheb(x,y,12,12);
    var cost=ZC.post[ii]+Math.abs(dc-P.postRing)*P.postRingW+(t>=450?dc*0.3:0);
    if(cost<G[ii])G[ii]=cost;
  }
  var sup=s.arena.supply,supGoal=false;
  if(sup&&t<sup.expireTick&&(sup.type==='rapid'||me.hp<me.maxHp)){
    var off=sup.type==='repair'?(me.hp===1?P.supRepair1:P.supRepair):P.supRapid;
    var tleft=sup.expireTick-t;
    for(var yy2=sup.y-1;yy2<=sup.y+1;yy2++)for(var xx2=sup.x-1;xx2<=sup.x+1;xx2++){
      if(!bodyOK(xx2,yy2)||!inZ(xx2,yy2,zt))continue;
      if(cheb(me.x,me.y,xx2,yy2)>tleft+2)continue;
      var ci2=yy2*25+xx2;if(off<G[ci2]){G[ci2]=off;supGoal=true;}
    }
  }
  // 攻击点：按“对手无处可躲”程度估值
  if(tgt){
    var val=1+(tgt.hp===1?2:0),tmi=ens.indexOf(tgt),al=new Float32Array(625);
    for(var dir=0;dir<4;dir++){
      for(var tc2=0;tc2<4;tc2++){
        var tcx=tgt.x+(tc2&1),tcy=tgt.y+(tc2>>1);
        for(k=0;k<4;k++){
          var mxx=tcx-DX[dir]*k,myy=tcy-DY[dir]*k;
          var gx=mxx-(dir===1?2:dir===3?-1:0),gy=myy-(dir===2?2:dir===0?-1:0);
          if(!bodyOK(gx,gy)||!inZ(gx,gy,zt)||ov(gx,gy,tgt.x,tgt.y))continue;
          var clear=true;
          for(var q3=0;q3<=k;q3++){var tt=cellAt(mxx+DX[dir]*q3,myy+DY[dir]*q3);if(tt===1||tt===2){clear=false;break;}}
          if(!clear)continue;
          al.fill(0);laneMap(gx,gy,dir,0,3,ens,null,al);
          var anyS=false,ps=[false,false,false,false,false],sw=0,m3,po3;
          for(m3=0;m3<5;m3++){po3=models[tmi][m3];ps[m3]=al[po3.y*25+po3.x]>0;if(!ps[m3]&&tgt.puOther[po3.y*25+po3.x]===0){anyS=true;sw+=po3.w0;}}
          var pHit=0,blind=!seenBy(tgt,t,gx,gy,false);
          for(m3=0;m3<5;m3++){
            po3=models[tmi][m3];
            var okSafe=!ps[m3]&&tgt.puOther[po3.y*25+po3.x]===0;
            var d0=anyS?(okSafe?po3.w0/sw:0):po3.w0;
            var ww=blind?po3.w0:(1-tgt.resp)*po3.w0+tgt.resp*d0;
            if(ps[m3])pHit+=ww;
          }
          var facing=(tgt.dir+2)%4===dir;
          var c=-val*P.trapK*pHit/cons+(facing?2.5:0)+(k<=0?1.0:0);
          var jj=gy*25+gx;
          if(c<G[jj])G[jj]=c;
        }
      }
    }
  }
  var U=field(G,edge,blocked);

  // ---- 区域惩罚
  function zdFor(zz,px2,py2){return bfsZoneC(zz)[py2*25+px2];}
  var zoneHitCost=costHit*0.85;
  function zNeedPen(px2,py2){
    var pen=0;
    if(Td>=0){
      var dz=zdFor(zoneAt(Td),px2,py2),gap=Td-t;
      if(dz>gap)pen+=(1+Math.floor((dz-gap-1)/10))*zoneHitCost;
      else if(gap-dz<2)pen+=(2-(gap-dz))*0.5;
    }
    if(S>0&&S!==Td&&S-t<=22){
      var dz2=zdFut[py2*25+px2],gap2=S-t-1;
      if(dz2>gap2)pen+=zoneHitCost;
      else if(gap2-dz2<3)pen+=(3-(gap2-dz2))*0.4;
    }
    return pen;
  }
  // 下一拍若是危险区结算拍，落在区外要吃一格装甲
  function zoneOutNext(px2,py2){
    var tt=t+1;
    return tt>=200&&tt%10===0&&!inZ(px2,py2,zoneAt(tt));
  }

  // ---- 两步搜索用：靠近的最多 3 名敌车的联合行动假设
  var rel=[];
  for(i=0;i<ens.length;i++)if(cheb(me.x,me.y,ens[i].x,ens[i].y)<=11)rel.push(i);
  rel.sort(function(a,b2){return cheb(me.x,me.y,ens[a].x,ens[a].y)-cheb(me.x,me.y,ens[b2].x,ens[b2].y);});
  rel=rel.slice(0,3);
  var joint=[{w:1,idx:[]}];
  for(var ri=0;ri<rel.length;ri++){
    var nj=[];
    for(j=0;j<joint.length;j++)for(k=0;k<5;k++){
      var pw=models[rel[ri]][k].w;if(pw<0.04)continue;
      nj.push({w:joint[j].w*pw,idx:joint[j].idx.concat([k])});
    }
    var tot=0;for(j=0;j<nj.length;j++)tot+=nj[j].w;
    for(j=0;j<nj.length;j++)nj[j].w/=tot;
    joint=nj;
  }
  var pfs=rel.map(function(ri2){return readyProb(ens[ri2],t)*ens[ri2].pfl*P.pf;});
  function nextRisk(npx,npy,expo){
    var tot=0;
    for(var jx=0;jx<joint.length;jx++){
      var jh=joint[jx],bestR=1;
      for(var m2=0;m2<5;m2++){
        var cx2=npx,cy2=npy;
        if(m2<4){cx2+=DX[m2];cy2+=DY[m2];if(!bodyOK(cx2,cy2))continue;}
        var blk=false;
        for(var a=0;a<rel.length;a++){var po=models[rel[a]][jh.idx[a]];if(ov(cx2,cy2,po.x,po.y)){blk=true;break;}}
        if(blk)continue;
        var rr;
        if(bulNext[cy2*25+cx2])rr=1;
        else{
          var safe=1;
          for(a=0;a<rel.length;a++){
            po=models[rel[a]][jh.idx[a]];
            if(po.lm[cy2*25+cx2]>0){safe*=1-pfs[a]*(seenBy(ens[rel[a]],t+1,cx2,cy2,expo)?1:0.15);}
          }
          rr=1-safe;
        }
        if(zoneOutNext(cx2,cy2))rr=Math.min(1,rr+0.85);
        if(rr<bestR)bestR=rr;
        if(bestR<=0)break;
      }
      tot+=jh.w*bestR;
    }
    return tot;
  }

  // 对向开火：双方炮弹在两车之间相撞湮灭（紧贴时互中）
  var cancels=[],myLaneN=lane(me.x,me.y,me.dir,10,LA),myLaneC=[];
  for(i=0;i<myLaneN;i++)myLaneC.push(LA[2*i],LA[2*i+1]);
  for(i=0;i<ens.length;i++){
    var ce=ens[i],can=false;
    if(ce.dir===(me.dir+2)%4){
      for(k=0;k<myLaneN;k++){
        if(cov(ce.x,ce.y,myLaneC[2*k],myLaneC[2*k+1])){can=k>=1;break;}
        var blk2=false;for(j=0;j<ens.length;j++)if(ens[j]!==ce&&cov(ens[j].x,ens[j].y,myLaneC[2*k],myLaneC[2*k+1])){blk2=true;break;}
        if(blk2)break;
      }
    }
    cancels.push(can);
  }
  var kOrd=t%4,myOrd=((('ABCD'.indexOf(me.id))-kOrd)+4)%4,movesBefore=ens.map(function(q5){return((('ABCD'.indexOf(q5.id))-kOrd)+4)%4<myOrd;});
  function posScore(npx,npy,nd,f){
    var protectedNow=(me.inv>0&&!f)||!vulnBase,cell=npy*25+npx,ii2;
    var safeP=bulNow[cell]?0:1;
    for(ii2=0;ii2<ens.length;ii2++){
      if(curProb[ii2][cell]>0){
        if(f&&cancels[ii2])continue;
        safeP*=1-curProb[ii2][cell]*readyProb(ens[ii2],t)*ens[ii2].pfl*P.pf*(seenBy(ens[ii2],t,me.x,me.y,exposedNow)?1:0.15);
      }
    }
    for(ii2=0;ii2<gh.length;ii2++)if(ghMaps[ii2][cell]>0)safeP*=1-ghCf[ii2];
    var pHit=1-safeP,sc3=0;
    if(!protectedNow)sc3-=pHit*costHit;
    var protNext=(me.inv>=2&&!f)||me.hurt>=3;
    var nr=protNext?0:nextRisk(npx,npy,f?true:(t+1-M.lastFireT<=8));
    sc3-=nr*costHit*P.nrW;
    if(bulNext[cell])sc3-=0.25;
    var cdAfter=f?(me.rapid>1?3:5):Math.max(0,me.fireCooldown-1);
    if(cdAfter<=0){
      var nl4=lane(npx,npy,nd,4,LB);
      for(ii2=0;ii2<ens.length;ii2++){var en2=ens[ii2];if(en2.inv>2)continue;for(var kk3=0;kk3<nl4;kk3++)if(cov(en2.x,en2.y,LB[2*kk3],LB[2*kk3+1])){sc3+=P.readyB*(1+(en2.hp===1?2:0));break;}}
    }
    var zp=zNeedPen(npx,npy);
    sc3-=zp;
    sc3-=U[cell]*P.lam;
    var mob=0;for(var dm=0;dm<4;dm++){var mx=npx+DX[dm],my=npy+DY[dm];if(bodyOK(mx,my)&&inZ(mx,my,z0))mob++;}
    if(mob<3)sc3-=P.mobW*(3-mob);
    for(ii2=0;ii2<M.hist.length;ii2++)if(M.hist[ii2][0]===npx&&M.hist[ii2][1]===npy)sc3-=P.histPen;
    return {score:sc3,pHit:pHit,nr:nr,U:U[cell],z:zp};
  }
  // ---- 候选评估
  var best=null,bestScore=-1e9,bestGain=0;
  for(var f=0;f<2;f++){
    if(f&&!canFire)continue;
    // 开火收益（行动前姿态射线 0..9，遇车身/地形停）
    var gain=0;
    if(f){
      var nl3=lane(me.x,me.y,me.dir,10,LA);
      var pk=[];
      for(i=0;i<ens.length;i++){
        var arr=new Float64Array(11);
        for(j=0;j<5;j++){
          var hh=models[i][j],fk=-1;
          for(k=0;k<nl3;k++)if(cov(hh.x,hh.y,LA[2*k],LA[2*k+1])){fk=k;break;}
          if(fk>=0)arr[fk]+=hh.w;
        }
        pk.push(arr);
      }
      for(i=0;i<ens.length;i++){
        var en=ens[i];if(en.inv>0)continue;
        var pIn=0,pFar=0;
        for(k=0;k<nl3;k++){
          if(pk[i][k]<=0)continue;
          var clearP=1;
          for(j=0;j<ens.length;j++){if(j===i)continue;var before=0;for(var kb=0;kb<k;kb++)before+=pk[j][kb];clearP*=1-Math.min(1,before);}
          if(k<=3)pIn+=pk[i][k]*clearP;else pFar+=pk[i][k]*clearP;
        }
        var pe=pIn+pFar*P.farHit;
        if(cancels[i])pe*=1-readyProb(en,t)*en.pfl*P.pf*0.9;
        if(en.hurt>1)pe*=0.2;
        gain+=pe*(1+(en.hp===1?2:0));
      }
    }
    var fireBonus=f?(gain-P.gainCost-(gain<P.gainThr?P.gainLow:0)):0;
    for(var mv=0;mv<5;mv++){
      // 目标格被敌车占用时：若对方在我之前行动且让开才能成功，否则原地转向
      var outs=[];
      if(mv===4)outs.push({x:me.x,y:me.y,d:me.dir,p:1});
      else{
        var nx=me.x+DX[mv],ny=me.y+DY[mv];
        if(!bodyOK(nx,ny))outs.push({x:me.x,y:me.y,d:mv,p:1});
        else{
          var pFree=1;
          for(i=0;i<ens.length;i++)if(ov(nx,ny,ens[i].x,ens[i].y)){
            var pv=0;
            if(movesBefore[i])for(j=0;j<5;j++){var ps3=models[i][j];if(!ov(nx,ny,ps3.x,ps3.y))pv+=ps3.w;}
            pFree*=pv;
          }
          if(pFree>0.001)outs.push({x:nx,y:ny,d:mv,p:pFree});
          if(pFree<0.999)outs.push({x:me.x,y:me.y,d:mv,p:1-pFree});
        }
      }
      var tot=0,dbgInfo='';
      for(var oi=0;oi<outs.length;oi++){
        var o=outs[oi],ps=posScore(o.x,o.y,o.d,f);
        tot+=o.p*ps.score;
        if(DBG)dbgInfo+=' ['+o.p.toFixed(2)+'@'+o.x+','+o.y+' pHit='+ps.pHit.toFixed(2)+' nr='+ps.nr.toFixed(2)+' U='+ps.U.toFixed(1)+' z='+ps.z.toFixed(1)+']';
      }
      var score=tot+fireBonus;
      if(mv<4&&mv===M.lastMv)score+=0.04;
      if(mv===4)score-=0.03;
      if(DBG)dbgRows.push(MN[mv]+(f?'+F':'')+' s='+score.toFixed(2)+dbgInfo+(f?' gain='+gain.toFixed(2):''));
      if(score>bestScore){bestScore=score;bestGain=f?gain:0;best={mv:mv,fire:!!f};}
    }
  }
  if(!best)best={mv:4,fire:false};
  M.lastMv=best.mv;
  M.hist.push([me.x,me.y]);if(M.hist.length>3)M.hist.shift();
  if(best.fire){M.fired={x:mzx(me.x,me.dir),y:mzy(me.y,me.dir),dir:me.dir,rapid:me.rapid>1};}
  var intent=best.fire?'pursue':(supGoal&&sup&&cheb(me.x,me.y,sup.x,sup.y)<9)?'resupply':tgt?'advance':'hold';
  if(zNeedPen(me.x,me.y)>0.5)intent='retreat';
  M.last=t;
  var out={move:MN[best.mv]||'stay',fire:!!best.fire,intent:intent};
  if(DBG)out.dbg={bestGain:bestGain,rows:dbgRows,tgt:tgt?tgt.id+'@'+tgt.x+','+tgt.y:'',resp:ens.map(function(q4){return q4.id+'@'+q4.x+','+q4.y+'d'+q4.dir+' r'+q4.resp.toFixed(2)+' pf'+q4.pfl.toFixed(2)+' rdy'+readyProb(q4,t).toFixed(2)+' ls'+q4.lastShot+' rp'+q4.rapid+' inv'+q4.inv;}).join(' | ')};
  return out;
}
// 异常时的最小保底：避开来袭子弹、向安全区内走，不开火
function fallback(s){
  var me=s.self,best='stay',bv=-1e9,mv,k;
  var z=zoneAt(s.tick);
  for(mv=0;mv<5;mv++){
    var nx=me.x,ny=me.y;
    if(mv<4){nx+=DX[mv];ny+=DY[mv];}
    if(nx<0||ny<0||nx>24||ny>24)continue;
    var m=s.map;
    if(!((m[ny][nx]===0||m[ny][nx]===4)&&(m[ny][nx+1]===0||m[ny][nx+1]===4)&&(m[ny+1][nx]===0||m[ny+1][nx]===4)&&(m[ny+1][nx+1]===0||m[ny+1][nx+1]===4)))continue;
    var v=-Math.abs(nx-12)*0.1-Math.abs(ny-12)*0.1;
    if(!inZ(nx,ny,z))v-=5;
    var bl=s.radar.bullets;
    for(k=0;k<bl.length;k++){
      var bx=bl[k].x,by=bl[k].y;
      for(var q=0;q<4;q++){if(bx>=nx&&bx<=nx+1&&by>=ny&&by<=ny+1){v-=20;break;}bx+=DX[bl[k].dir];by+=DY[bl[k].dir];}
    }
    for(k=0;k<s.radar.tanks.length;k++){var e=s.radar.tanks[k];if(nx<e.x+2&&nx+2>e.x&&ny<e.y+2&&ny+2>e.y)v-=50;}
    if(v>bv){bv=v;best=mv<4?MN[mv]:'stay';}
  }
  return{move:best,fire:false,intent:'retreat'};
}
return function(state){
  try{return think(state);}catch(err){
    try{return fallback(state);}catch(err2){return{move:'stay',fire:false,intent:'hold'};}
  }
};
})();
function decide(state){return KESTREL(state);}

