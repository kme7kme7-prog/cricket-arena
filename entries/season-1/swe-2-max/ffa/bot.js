'use strict';
// swe2-max ffa bot — generals.io style 4-player free-for-all
// Modern 2D protocol. act(obs) -> [pass,row,col,dir,split], dir 0/1/2/3 = U/D/L/R.
// Key differences vs duel: per-seat enemy tracking via `owners`, gen capture
// inherits victim's whole board at half armies, no map symmetry to exploit.
const DIRS = [[-1,0],[1,0],[0,-1],[0,1]];
let M = null;

function reset(){ M = null; }

function init(obs){
  const H = obs.armies.length, W = obs.armies[0].length, N = H*W;
  M = { H, W, N, turn:-1, seat:obs.player,
    terrain:new Int8Array(N).fill(-1),   // -1 unknown, 0 open, 1 mountain, 2 city
    seen:new Uint8Array(N), sif:new Uint8Array(N),
    myGen:-1,
    enemyGens:new Int16Array(4).fill(-1), // last-seen general cell per seat
    dead:new Uint8Array(4) };
}

function updateKnowledge(obs){
  const H=M.H, W=M.W;
  for(let r=0;r<H;r++)for(let c=0;c<W;c++){
    const i=r*W+c;
    M.sif[i] = obs.structures_in_fog[r][c] ? 1 : 0;
    const ow = obs.owners[r][c];           // -3 fog, -2 mtn, -1 neutral, 0-3 seat
    if(!obs.visible_cells[r][c]) continue;
    M.seen[i]=1;
    const mount=obs.mountains[r][c], city=obs.castles[r][c];
    M.terrain[i] = mount?1:(city?2:0);
    if(obs.generals[r][c]){
      if(ow===M.seat) M.myGen=i;
      else if(ow>=0) M.enemyGens[ow]=i;
    } else {
      // a tracked enemy gen that is now visible but no longer a general:
      // moved away (drop track) or captured (seat dead, cell became a city)
      for(let s=0;s<4;s++){
        if(M.enemyGens[s]===i){
          M.enemyGens[s]=-1;
          if(ow!==s && ow>=0) M.dead[s]=1;
        }
      }
    }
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

  // flatten per-turn arrays; owner[] keeps the seat id for targeting
  const own=new Uint8Array(N),opp=new Uint8Array(N),army=new Int32Array(N),
        neut=new Uint8Array(N),owner=new Int8Array(N);
  for(let r=0;r<H;r++){const oc=obs.owned_cells[r],ow=obs.owners[r],
        ar=obs.armies[r];
    for(let c=0;c<W;c++){const i=r*W+c;
      own[i]=oc[c];army[i]=ar[c];owner[i]=ow[c];
      opp[i]=ow[c]>=0&&ow[c]!==M.seat?1:0;
      neut[i]=ow[c]===-1?1:0;}}

  const mount=i=>M.terrain[i]===1;
  const isCity=i=>M.terrain[i]===2;
  const isEnemyGen=i=>{const o=owner[i];return o>=0&&o!==M.seat&&M.enemyGens[o]===i;};
  const blocked=new Uint8Array(N);
  for(let i=0;i<N;i++) if(M.terrain[i]===1||M.sif[i]) blocked[i]=1;

  // --- BFS fields ---
  // dFront: distance to nearest non-own OPEN cell. Non-own cities are walls for
  // pathing (a stack parked at a city it can't take must march elsewhere);
  // siege flow is handled by dObj.
  const blockedExp=Uint8Array.from(blocked);
  for(let i=0;i<N;i++) if(isCity(i)&&!own[i]) blockedExp[i]=1;
  const frontSources=[];
  for(let i=0;i<N;i++) if(!own[i]&&!blockedExp[i]) frontSources.push(i);
  const dFront=bfs(N,frontSources,blockedExp);
  const objSources=[];
  for(let s=0;s<4;s++) if(M.enemyGens[s]>=0) objSources.push(M.enemyGens[s]);
  for(let i=0;i<N;i++) if(isCity(i)&&!own[i]) objSources.push(i);
  // enemy cells bordering our land are objectives too (flow armies to the fight)
  for(let i=0;i<N;i++) if(opp[i]){ for(const nb of nbrs(i,H,W)){ if(own[nb]){objSources.push(i);break;} } }
  const dObj=bfs(N,objSources.length?objSources:[M.myGen],blocked);
  const enSources=[]; for(let i=0;i<N;i++) if(opp[i]) enSources.push(i);
  const dEnemy=enSources.length?bfs(N,enSources,blocked):null;
  const dHome=bfs(N,[M.myGen],blocked);

  const endgame = t>=1200;
  const g=M.myGen, gr=(g/W)|0, gc=g%W;
  const anyGenKnown = M.enemyGens.some(x=>x>=0);

  // per-seat visible strength: hit the land leader hardest (anti-snowball)
  const seatLand=[0,0,0,0];
  for(let i=0;i<N;i++) if(opp[i]) seatLand[owner[i]]++;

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
  // phase A (early): full outflow for expansion tempo; phase B: keep a garrison.
  // Enemy contact arrives later on bigger maps — scale the phase switch.
  // Full drain also ends the moment any enemy shows up near home: a ball forming
  // in fog needs the garrison banked BEFORE it is adjacent.
  const earlyPhase = t < 80+H*2 && !(dEnemy && (massThreat>=12 || dEnemy[g]<=4));
  const genFloor = 16;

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
    // cannot save: kite the general through own land, away from enemies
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

  // spearhead: biggest own stack near a known enemy general drives the assault
  let spear=-1;
  if(anyGenKnown){
    let ba=0;
    for(let i=0;i<N;i++) if(own[i]&&dObj[i]<=4&&army[i]>ba){ba=army[i];spear=i;}
  }

  // chip-and-kill: two adjacent own stacks can combine against an enemy general
  for(let s=0;s<4;s++){
    const eg=M.enemyGens[s];
    if(eg<0||!opp[eg]) continue;
    const adjOwn=[];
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
          if(isGen&&genPinned&&!isEnemyGen(n)) continue; // pinned gen can't counterattack unless it's the kill
          if(isEnemyGen(n)) tryMove(1e8+mvEff-d,r,c,k,sp); // capture inherits their whole board
          else if(isCity(n)) tryMove(9000+mvEff-d,r,c,k,sp);
          else{
            let sc=150+Math.min(60,d)+Math.min(40,(mvEff-d)*0.3);
            // anti-snowball: prefer biting the visible land leader
            sc+=Math.min(90, seatLand[owner[n]]*0.9);
            if(anyGenKnown&&dObj[n]<=2) sc+=250;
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
      let bs=-1;
      for(const nb of nbrs(i,H,W)) if(own[nb]&&dEnemy[nb]>dEnemy[i]) bs=nb;
      if(bs>=0&&45>best){const br=(i/W)|0,bc=i%W;best=45;br_=br;bc_=bc;bd=dirTo(br,bc,(bs/W)|0,bs%W);bsplit=0;}
    }
  }

  if(br_<0) return [1,0,0,0,0];
  return [0,br_,bc_,bd,bsplit];
}

module.exports={act,reset};
