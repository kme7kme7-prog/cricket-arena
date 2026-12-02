'use strict';
// swe2-max duel bot — generals.io style 1v1
// Modern 2D protocol. act(obs) -> [pass,row,col,dir,split], dir 0/1/2/3 = U/D/L/R.
const DIRS = [[-1,0],[1,0],[0,-1],[0,1]];
let M = null;

function reset(){ M = null; }

function init(obs){
  const H = obs.armies.length, W = obs.armies[0].length, N = H*W;
  M = { H, W, N, turn:-1, seat:obs.player,
    terrain:new Int8Array(N).fill(-1),   // -1 unknown, 0 open, 1 mountain, 2 city
    seen:new Uint8Array(N), sif:new Uint8Array(N),
    myGen:-1, enemyGen:-1, symOK:[1,1,1,1], symMap:null, genCands:[] };
  const S = H; // maps are square
  const pf = [
    (r,c)=>[S-1-r,S-1-c], (r,c)=>[r,S-1-c],
    (r,c)=>[S-1-r,c],     (r,c)=>[S-1-c,S-1-r],
  ];
  M.symMap = pf.map(f=>{
    const m = new Int16Array(N);
    for(let r=0;r<H;r++)for(let c=0;c<W;c++){const p=f(r,c); m[r*W+c]=p[0]*W+p[1];}
    return m;
  });
}

function symInvalidate(s){ if(M.symOK[s]) M.symOK[s]=0; }

// validate symmetry hypotheses against a newly-typed cell i
function symCheckCell(i){
  const ti = M.terrain[i];
  for(let s=0;s<4;s++){
    if(!M.symOK[s]) continue;
    const p = M.symMap[s][i];
    if(p===i) continue;
    const tp = M.terrain[p];
    if(tp >= 0){ if(tp !== ti) symInvalidate(s); }
    else if(M.sif[p]){ if(ti === 0) symInvalidate(s); }
    else { if(ti !== 0) symInvalidate(s); } // p is fog non-structure => open
  }
}

function updateKnowledge(obs){
  const H=M.H, W=M.W;
  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    const i=r*W+c;
    M.sif[i] = obs.structures_in_fog[r][c] ? 1 : 0;
    if(!obs.visible_cells[r][c]) continue;
    M.seen[i]=1;
    const mount=obs.mountains[r][c], city=obs.castles[r][c];
    const t = mount?1:(city?2:0);
    if(M.terrain[i]!==t){ M.terrain[i]=t; symCheckCell(i); }
    if(obs.generals[r][c]){
      if(obs.opponent_cells[r][c]) M.enemyGen=i;
      if(obs.owned_cells[r][c]) M.myGen=i;
    }
  }
  if(M.enemyGen>=0){
    for(let s=0;s<4;s++) if(M.symOK[s] && M.symMap[s][M.myGen]!==M.enemyGen) symInvalidate(s);
    M.genCands=[M.enemyGen];
  } else {
    const cands=[];
    for(let s=0;s<4;s++){
      if(!M.symOK[s]) continue;
      const p=M.symMap[s][M.myGen];
      if(M.terrain[p]===1){ symInvalidate(s); continue; }
      if(M.seen[p] && !obs.generals[(p/W)|0][p%W]){ symInvalidate(s); continue; }
      cands.push(p);
    }
    M.genCands=[...new Set(cands)];
  }
}

function bfs(N, sources, blocked){
  const dist=new Int16Array(N).fill(-1), q=new Int32Array(N);
  let hd=0, tl=0;
  for(const s of sources){ if(dist[s]<0){dist[s]=0; q[tl++]=s;} }
  const W=M.W,H=M.H;
  while(hd<tl){
    const x=q[hd++], r=(x/W)|0, c=x%W;
    for(const [dr,dc] of DIRS){
      const nr=r+dr,nc=c+dc;
      if(nr<0||nr>=H||nc<0||nc>=W) continue;
      const ni=nr*W+nc;
      if(dist[ni]>=0||blocked[ni]) continue;
      dist[ni]=dist[x]+1; q[tl++]=ni;
    }
  }
  return dist;
}
function nbrs(i,H,W){
  const r=(i/W)|0,c=i%W,out=[];
  for(const [dr,dc] of DIRS){const nr=r+dr,nc=c+dc;
    if(nr>=0&&nr<H&&nc>=0&&nc<W)out.push(nr*W+nc);}
  return out;
}
function dirTo(r,c,nr,nc){
  if(nr===r-1)return 0; if(nr===r+1)return 1; if(nc===c-1)return 2; return 3;
}

function act(obs){
  if(!M || (obs.timestep===0 && M.turn>0)) init(obs);
  M.turn=obs.timestep;
  updateKnowledge(obs);
  const H=M.H,W=M.W,N=M.N,t=obs.timestep;

  // flatten per-turn arrays
  const own=new Uint8Array(N),opp=new Uint8Array(N),army=new Int32Array(N),
        neut=new Uint8Array(N);
  for(let r=0;r<H;r++){const oc=obs.owned_cells[r],op=obs.opponent_cells[r],
        ar=obs.armies[r],nt=obs.neutral_cells[r];
    for(let c=0;c<W;c++){const i=r*W+c;
      own[i]=oc[c];opp[i]=op[c];army[i]=ar[c];neut[i]=nt[c];}}

  const mount=i=>M.terrain[i]===1;
  const isCity=i=>M.terrain[i]===2;
  const blocked=new Uint8Array(N);
  for(let i=0;i<N;i++) if(M.terrain[i]===1||M.sif[i]) blocked[i]=1;

  // --- BFS fields ---
  // dFront: distance to nearest non-own OPEN cell (expansion frontier).
  // Neutral cities are excluded entirely — sources AND traversal — because a
  // stack parked at a city it can't take would otherwise see fake descent
  // distances through the city wall and freeze. Siege flow uses dObj instead.
  const blockedExp=Uint8Array.from(blocked);
  for(let i=0;i<N;i++) if(isCity(i)&&!own[i]) blockedExp[i]=1;
  const frontSources=[];
  for(let i=0;i<N;i++) if(!own[i]&&!blockedExp[i]) frontSources.push(i);
  const dFront=bfs(N,frontSources,blockedExp);
  const objSources=[...M.genCands];
  for(let i=0;i<N;i++) if(isCity(i)&&!own[i]) objSources.push(i);
  // enemy cells bordering our land are objectives too (flow armies to the fight)
  for(let i=0;i<N;i++) if(opp[i]){ for(const nb of nbrs(i,H,W)){ if(own[nb]){objSources.push(i);break;} } }
  const dObj=bfs(N,objSources.length?objSources:[M.myGen],blocked);
  const enSources=[]; for(let i=0;i<N;i++) if(opp[i]) enSources.push(i);
  const dEnemy=enSources.length?bfs(N,enSources,blocked):null;
  const dHome=bfs(N,[M.myGen],blocked);

  const endgame = t>=1200;
  const g=M.myGen, gr=(g/W)|0, gc=g%W;

  // --- threat on our general ---
  let genNeed=0, bigAdjOpp=0, threatCell=-1;
  for(const nb of nbrs(g,H,W)){
    if(opp[nb]){
      bigAdjOpp=Math.max(bigAdjOpp,army[nb]);
      if(army[nb]>army[g]){ // their toMove (a-1) >= our garrison => lethal-or-tie
        if(army[nb]-army[g]>genNeed) threatCell=nb;
        genNeed=Math.max(genNeed,army[nb]-army[g]);
      }
    }
  }
  // biggest seen enemy stack near home (a marching deathball)
  let massThreat=0, massCell=-1;
  if(dEnemy) for(let i=0;i<N;i++) if(opp[i]&&dHome[i]<=8&&army[i]>massThreat){massThreat=army[i];massCell=i;}
  const defendMode = genNeed>0 || massThreat>=25;
  const alert = defendMode || (dEnemy && dEnemy[g]<=3);
  // crisis: a ball we cannot outmass at home is close — everything rallies inward
  const crisis = massCell>=0 && massThreat>army[g] && dHome[massCell]<=6;
  // general may not leave while a meaningful enemy sits adjacent or a ball nears
  const genPinned = bigAdjOpp>=Math.max(5,army[g]*0.4) || massThreat>=army[g]*0.5;
  // phase A (early): full outflow for expansion tempo; phase B: keep a garrison
  const earlyPhase = t<110;
  const genFloor = 12;

  // --- emergency save ---
  if(genNeed>0){
    // reinforcement resolves before their attack: pick the neighbor that best saves
    let bs=-1,ba=-1;
    for(const nb of nbrs(g,H,W)) if(own[nb]&&army[nb]>ba){ba=army[nb];bs=nb;}
    const saved = bs>=0 && (army[g]+ba-1 > (threatCell>=0?army[threatCell]-1:0));
    if(saved) return [0,(bs/W)|0,bs%W,dirTo((bs/W)|0,bs%W,gr,gc),0];
    // otherwise kill the threat before it strikes (normal attack resolves first)
    if(threatCell>=0){
      let ks=-1,ka=0;
      for(const nb of nbrs(threatCell,H,W)) if(own[nb]&&army[nb]-1>army[threatCell]&&army[nb]>ka){ka=army[nb];ks=nb;}
      if(ks>=0) return [0,(ks/W)|0,ks%W,dirTo((ks/W)|0,ks%W,(threatCell/W)|0,threatCell%W),0];
      // gen counterattack leaves 1 but trades garrison for the threat
      if(army[g]-1>army[threatCell]) return [0,gr,gc,dirTo(gr,gc,(threatCell/W)|0,threatCell%W),0];
    }
    if(bs>=0&&ba>1) return [0,(bs/W)|0,bs%W,dirTo((bs/W)|0,bs%W,gr,gc),0];
    // cannot save: kite the general through own land, away from the biggest threat.
    // Moving into an own cell merges armies, keeps the stack, and buys turns for convergence.
    let kb=-1,kd=-1,karmy=-1;
    for(const nb of nbrs(g,H,W)){
      if(!own[nb]||mount(nb)) continue;
      const dd=dEnemy?dEnemy[nb]:0;
      if(dd>kd||(dd===kd&&army[nb]>karmy)){kd=dd;karmy=army[nb];kb=nb;}
    }
    if(kb>=0) return [0,gr,gc,dirTo(gr,gc,(kb/W)|0,kb%W),0];
    return [1,0,0,0,0];
  }

  // --- global move scoring ---
  let best=0, br_=-1,bc_=-1,bd=0,bsplit=0;
  const tryMove=(score,r,c,d,split)=>{ if(score>best){best=score;br_=r;bc_=c;bd=d;bsplit=split;} };

  // spearhead: biggest own stack near the enemy general drives the assault
  let spear=-1;
  if(M.enemyGen>=0){
    let ba=0;
    for(let i=0;i<N;i++) if(own[i]&&dObj[i]<=4&&army[i]>ba){ba=army[i];spear=i;}
  }

  // chip-and-kill: two adjacent own stacks can combine against an enemy general
  if(M.enemyGen>=0){
    const eg=M.enemyGen, adjOwn=[];
    for(const nb of nbrs(eg,H,W)) if(own[nb]&&army[nb]>1) adjOwn.push(nb);
    if(adjOwn.length>=2){
      adjOwn.sort((a,b)=>army[b]-army[a]);
      const a1=adjOwn[0], rest=army[eg]-(army[a1]-1);
      if(army[a1]-1<=army[eg] && army[adjOwn[1]]-1>rest)
        return [0,(a1/W)|0,a1%W,dirTo((a1/W)|0,a1%W,(eg/W)|0,eg%W),0];
    }
  }
  // chip-and-take: two adjacent stacks combine to crack a non-own city
  for(let i=0;i<N;i++){
    if(!isCity(i)||own[i]) continue;
    const adjOwn=[];
    for(const nb of nbrs(i,H,W)) if(own[nb]&&army[nb]>1) adjOwn.push(nb);
    if(adjOwn.length<2) continue;
    adjOwn.sort((a,b)=>army[b]-army[a]);
    const a1=adjOwn[0],a2=adjOwn[1];
    const def=army[i];
    if(army[a1]-1>def) continue;                 // a1 can take it outright (scored below)
    if((army[a1]-1)+(army[a2]-1)>def){
      const r=(a1/W)|0,c=a1%W;
      return [0,r,c,dirTo(r,c,(i/W)|0,i%W),0];   // chip now, a2 finishes next turn
    }
  }

  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    const s=r*W+c;
    if(!own[s]||army[s]<=1) continue;
    const isGen=(s===g), isSpear=(s===spear);
    const mv=army[s]-1;
    // general: early split=0 (tempo), later split=1 to keep half-garrison
    const sp=isGen&&!earlyPhase?1:0;
    const mvEff=isGen&&sp?Math.floor(army[s]/2):mv;
    if(mvEff<1) continue;
    if(isGen&&!earlyPhase&&army[s]<2*genFloor) continue; // keep >=genFloor home
    for(let k=0;k<4;k++){
      const nr=r+DIRS[k][0],nc=c+DIRS[k][1];
      if(nr<0||nr>=H||nc<0||nc>=W) continue;
      const n=nr*W+nc;
      if(mount(n)) continue;
      if(own[n]){
        if(isGen&&genPinned) continue; // no leaving home while enemy at the gate
        const toFront=(dFront[n]<0?1e9:dFront[n])<(dFront[s]<0?1e9:dFront[s]);
        const toObj=dObj[n]<dObj[s];
        const crisisIn=crisis&&dHome[s]<=8&&dHome[n]<dHome[s];
        const toHome=(defendMode&&dHome[s]<=7&&dHome[n]<dHome[s])||crisisIn;
        const stage=(dFront[n]===dFront[s]&&army[n]>army[s]);
        if(!(toFront||toObj||toHome||stage)) continue;
        let sc=8+Math.min(45,mvEff*0.10);
        // objective flow counts when we send real armies or join a stack;
        // trickling 1s onto stub cells near a city just makes dead weight
        if(toObj&&(mvEff>=4||army[n]>=6)) sc+=10;
        if(toHome) sc+=70;
        if(crisisIn) sc+=180;                             // deathball inbound: pour inward
        if(crisis&&n===g) sc+=120;                        // direct reinforcement of the gen
        if(stage) sc+=8;
        if(endgame) sc+=10;
        if(isSpear&&toObj) sc+=40; // spearhead marches on the enemy general
        tryMove(sc,r,c,k,sp);
        continue;
      }
      if(opp[n]){
        const d=army[n];
        if(mvEff>d){
          if(isGen&&genPinned&&!(n===M.enemyGen)) continue; // pinned gen can't counterattack unless it's the kill
          if(n===M.enemyGen) tryMove(1e8,r,c,k,sp);
          else if(isCity(n)) tryMove(9000+mvEff-d,r,c,k,sp);
          else{
            let sc=150+Math.min(60,d)+Math.min(40,(mvEff-d)*0.3);
            if(M.enemyGen>=0&&dObj[n]<=2) sc+=250;
            if(alert&&dHome[n]<dHome[s]) sc+=50;
            if(isSpear&&dObj[n]<dObj[s]) sc+=40;
            tryMove(sc,r,c,k,sp);
          }
        }
        continue;
      }
      if(neut[n]){
        if(isCity(n)){
          if(mvEff>army[n]) tryMove(8000+mvEff-army[n],r,c,k,sp);
        }else{
          // prefer expansions that keep momentum: bigger stacks keep marching
          let sc=26+6*Math.min(mvEff,10);
          if(mvEff<=2) sc=Math.min(sc,25); // tiny pushes stall the frontier
          for(const nb of nbrs(n,H,W)) if(!own[nb]&&!mount(nb)) sc+=3;
          if(dObj[n]<dObj[s]) sc+=10;
          tryMove(sc,r,c,k,sp);
        }
        continue;
      }
      if(M.sif[n]&&mvEff>55) tryMove(300,r,c,k,sp);
    }
  }

  // threatened structures & doomed stacks
  for(let i=0;i<N;i++){
    if(!own[i]) continue;
    let need=0;
    for(const nb of nbrs(i,H,W)) if(opp[nb]) need=Math.max(need,army[nb]-1-army[i]);
    if(need<=0) continue;
    if(isCity(i)){
      let bs=-1,ba=0;
      for(const nb of nbrs(i,H,W)) if(own[nb]&&army[nb]>ba){ba=army[nb];bs=nb;}
      if(bs>=0&&ba>1){
        const sc=6000+ba-army[i];
        if(sc>best){const br=(bs/W)|0,bc=bs%W;best=sc;br_=br;bc_=bc;bd=dirTo(br,bc,(i/W)|0,i%W);bsplit=0;}
      }
    }else if(army[i]>20&&dEnemy){
      // retreat a meaningful stack away from the threat
      let bs=-1,bd_=-1;
      for(const nb of nbrs(i,H,W)) if(own[nb]&&dEnemy[nb]>dEnemy[i]){bd_=1;bs=nb;}
      if(bs>=0&&45>best){const br=(i/W)|0,bc=i%W;best=45;br_=br;bc_=bc;bd=dirTo(br,bc,(bs/W)|0,bs%W);bsplit=0;}
    }
  }

  if(br_<0) return [1,0,0,0,0];
  return [0,br_,bc_,bd,bsplit];
}

module.exports={act,reset};
