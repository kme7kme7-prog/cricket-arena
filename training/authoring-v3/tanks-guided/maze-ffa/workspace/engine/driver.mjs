// maze-ffa 驱动：maze-tanks-1.3.0 内核（engine/maze/engine/* 逐字节复制）。
// 引擎原生 createMatch({players:4,rounds:7,seed})；bot 为 ESM
// (export act/reset/name)，这里把源码剥掉 export 前缀装进 vm 沙箱逐席运行，
// 每席注入独立确定性 Math.random（批次密钥派生），单次 act 由 vm 超时打断。
// 计分（回合胜场 + 可配置 tiebreak）由本层包装。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createMatch,step,getView,hashState,sanitizeAction,RULES,RULES_VERSION} from './maze/engine/engine.js';
import {allPairs} from './maze/engine/maze.js';
import {makeRandomFn} from './maze/engine/rng.js';
import {replayMatch} from './maze/runner/runner.js';

export const VARIANT='cricket-arena/maze-tanks-1.3.0/ffa';
export const SEATS=4;
export const MAPS=['set-a','set-b','set-c'];
export const CAPS=[7];
export const SIDES=[0,1,2,3];
const sha=data=>createHash('sha256').update(data).digest('hex');
const json=JSON.stringify;
const CODE='0123456789abcdefghijklmnopqrstuv';
const STEP_MS=50,MAX_TIMEOUTS=100,MAX_ERRORS=20,RESET_MS=2000;
const HERE=path.dirname(fileURLToPath(import.meta.url));

export function mapSeed(seed,size){
  // 三个种子组 × 公开子种子 → u32；派生只依赖文本，引擎语义不受影响。
  return (parseInt(sha(`${VARIANT}:${size}:${seed}`).slice(0,8),16)>>>0);
}
export function initialDigest({size,seed,cap}){return sha(json({variant:VARIANT,set:size,seed:seed>>>0,rounds:cap}));}

const BANNED=[
  [/\bimport\s+[\w*{('"]|\bimport\s*\(/,'import'],[/\brequire\s*\(/,'require'],[/\bprocess\b/,'process'],
  [/\beval\s*\(/,'eval'],[/\bDate\b/,'Date'],[/\bperformance\b/,'performance'],
  [/\bsetTimeout\b/,'setTimeout'],[/\bsetInterval\b/,'setInterval'],[/\bqueueMicrotask\b/,'queueMicrotask'],
  [/\bfetch\s*\(/,'fetch'],[/\bXMLHttpRequest\b/,'XMLHttpRequest'],[/\bWebSocket\b/,'WebSocket'],
  [/\blocalStorage\b/,'localStorage'],[/\bindexedDB\b/,'indexedDB'],[/\bWorker\b/,'Worker'],
  [/\bglobalThis\b/,'globalThis'],[/\basync\b/,'async'],[/\bawait\b/,'await'],[/\bPromise\b/,'Promise'],
  [/\bFunction\s*\(/,'Function'],[/\barguments\b/,'arguments']];
export function checkSource(text){
  if(typeof text!=='string')return {ok:false,error:'bot 源码必须是字符串'};
  if(new TextEncoder().encode(text).length>65536)return {ok:false,error:'bot 源码超过 65536 字节'};
  for(const [re,name] of BANNED){
    const m=re.exec(text);
    if(m){
      const before=text.slice(0,m.index);
      const line=before.split('\n').length;
      const snippet=(text.split('\n')[line-1]||'').trim().slice(0,80);
      return {ok:false,error:`bot 源码第 ${line} 行不允许使用 ${name}（静态扫描包含注释）：${snippet}`};
    }
  }
  if(!/\bexport\s+function\s+act\b|\bexport\s+(const|let|var)\s+act\b/.test(text))
    return {ok:false,error:'缺少 export function act(view, seat)'};
  return {ok:true};
}

// ESM → vm：剥 export 前缀，合约只允许 export function/const/let/var。
function toSandboxSource(src){
  return src.replace(/\bexport\s+(?=(async\s+)?function\b)/g,'')
    .replace(/\bexport\s+(?=(const|let|var)\b)/g,'')
    .replace(/\bexport\s*\{[^}]*\}\s*;?/g,'')
    +'\n;globalThis.__api={act:typeof act==="function"?act:null,reset:typeof reset==="function"?reset:null};';
}

const BRIDGE_SCRIPT=new vm.Script(`
(() => {
  const deepFreeze = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      for (const key of Object.keys(value)) deepFreeze(value[key]);
      Object.freeze(value);
    }
    return value;
  };
  __guestRules = deepFreeze(JSON.parse(__rulesJson));
  __guestMaze = null;
  __setMaze = (mazeJson) => {
    const p = JSON.parse(mazeJson);
    const cols = p.cols, rows = p.rows, cell = p.cell, N = cols * rows;
    const v = Object.freeze(p.v.slice());
    const h = Object.freeze(p.h.slice());
    const walls = Object.freeze(p.walls.map((w) => Object.freeze(w.slice())));
    const dist = p.dist;
    const mz = {
      cols, rows, cell,
      wallThickness: p.wallThickness,
      symmetry: p.symmetry,
      v, h, walls,
      cellAt: (x, y) => {
        let c = Math.floor(x / cell), r = Math.floor(y / cell);
        if (c < 0) c = 0; else if (c >= cols) c = cols - 1;
        if (r < 0) r = 0; else if (r >= rows) r = rows - 1;
        return r * cols + c;
      },
      cellCenter: (i) => [(i % cols + 0.5) * cell, (((i / cols) | 0) + 0.5) * cell],
      open: (c, r, dir) => {
        if (dir === 0) return c < cols - 1 && v[r * (cols + 1) + c + 1] === 0;
        if (dir === 1) return r < rows - 1 && h[(r + 1) * cols + c] === 0;
        if (dir === 2) return c > 0 && v[r * (cols + 1) + c] === 0;
        return r > 0 && h[r * cols + c] === 0;
      },
      distance: (a, b) => (a >= 0 && a < N && b >= 0 && b < N ? dist[a * N + b] : -1),
    };
    __guestMaze = Object.freeze(mz);
    return true;
  };
  __callAct = (viewJson, seat) => {
    const v = JSON.parse(viewJson);
    v.me = v.tanks[seat];
    v.maze = __guestMaze;
    v.rules = __guestRules;
    return __api.act(v, seat);
  };
  __callReset = (infoJson) => {
    if (typeof __api.reset !== 'function') return undefined;
    const info = JSON.parse(infoJson);
    info.rules = __guestRules;
    return __api.reset(info);
  };
})()
`);

function mazePayload(maze){
  return json({cols:maze.cols,rows:maze.rows,cell:maze.cell,wallThickness:maze.t,symmetry:maze.sym,
    v:maze.v,h:maze.h,walls:maze.walls,dist:Array.from(allPairs(maze))});
}

function viewPayload(view){
  return json({rulesVersion:view.rulesVersion,seat:view.seat,tick:view.tick,round:view.round,
    roundsTotal:view.roundsTotal,roundTick:view.roundTick,phase:view.phase,scores:view.scores,
    roundKills:view.roundKills,tanks:view.tanks,shots:view.shots,mines:view.mines,crates:view.crates,
    beams:view.beams,chargeBeams:view.chargeBeams});
}

function loadBot(code,rng){
  const checked=checkSource(code);
  if(!checked.ok)throw Object.assign(new Error(checked.error),{code:'error'});
  const ctx=vm.createContext({},{codeGeneration:{strings:false,wasm:false}});
  const setRng=new vm.Script('(fn)=>{Math.random=fn;}').runInContext(ctx,{timeout:RESET_MS});
  setRng(rng);
  ctx.__rulesJson=json(RULES);
  BRIDGE_SCRIPT.runInContext(ctx,{timeout:RESET_MS});
  delete ctx.__rulesJson;
  try{new vm.Script(toSandboxSource(code)).runInContext(ctx,{timeout:RESET_MS});}
  catch(e){throw Object.assign(new Error(String(e&&e.message||e).slice(0,160)),{code:'error'});}
  const actScript=new vm.Script('__out=__callAct(__viewJson,__seat)');
  const resetScript=new vm.Script('__out=__callReset(__infoJson)');
  const mazeScript=new vm.Script('__out=__setMaze(__mazeJson)');
  return {
    setMaze(payload){
      ctx.__mazeJson=payload;ctx.__out=undefined;
      mazeScript.runInContext(ctx,{timeout:RESET_MS});
      ctx.__mazeJson=undefined;
    },
    call(k,a,b,ms){
      const script=k==='act'?actScript:resetScript;
      if(k==='act'){ctx.__viewJson=a;ctx.__seat=b;}
      else ctx.__infoJson=a;
      ctx.__out=undefined;
      try{script.runInContext(ctx,{timeout:ms});return {ok:true,value:ctx.__out};}
      catch(e){const timeout=/timed out/i.test(String(e&&e.message||e));
        return {ok:false,timeout,error:String(e&&e.message||e).slice(0,200)};}
    },
  };
}

function scoring(){
  try{
    const cfg=JSON.parse(fs.readFileSync(path.join(HERE,'../bot-authoring/authoring-policy.json'),'utf8'));
    return cfg.scoring||{};
  }catch{return {};}
}

// 战斗指纹：击杀/反弹击杀/自爆/敌杀死因归因（武器+反弹跳数）/超时回合（供计分 tiebreak、feedback、check-bot）。
export function fightStats(events,n=SEATS){
  const emptyWeapons=()=>({bullet:0,gatling:0,laser:0,missile:0,mine:0,frag:0,other:0});
  const out=Array.from({length:n},()=>({kills:0,bounceKills:0,selfDeaths:0,
    selfByWeapon:emptyWeapons(),
    killedByWeapon:emptyWeapons(),
    killedByBounce:{direct:0,b1:0,b2p:0},
    deaths:0,timeoutRounds:0,timeoutKillWins:0,rounds:0}));
  for(const e of events){
    const kind=e.type||e.kind;
    if(kind==='kill'){
      out[e.victim].deaths++;
      const rawW=e.weapon==='piece'?'frag':(e.weapon||'other');
      if(e.killer===e.victim){
        out[e.victim].selfDeaths++;
        const key=Object.prototype.hasOwnProperty.call(out[e.victim].selfByWeapon,rawW)?rawW:'other';
        out[e.victim].selfByWeapon[key]++;
      }
      else{
        out[e.killer].kills++;
        if(e.bounces>0)out[e.killer].bounceKills++;
        const key=Object.prototype.hasOwnProperty.call(out[e.victim].killedByWeapon,rawW)?rawW:'other';
        out[e.victim].killedByWeapon[key]++;
        const b=e.bounces||0;
        if(b<=0)out[e.victim].killedByBounce.direct++;
        else if(b===1)out[e.victim].killedByBounce.b1++;
        else out[e.victim].killedByBounce.b2p++;
      }
    }
    if(kind==='roundEnd'){
      if(e.reason==='timeout')for(const o of out)o.timeoutRounds++;
      if(e.reason==='timeout-kills'&&typeof e.winner==='number'&&out[e.winner])out[e.winner].timeoutKillWins++;
    }
    if(kind==='roundStart')for(const o of out)o.rounds++;
  }
  return out;
}

function rankSeats(state,fstats,tiebreak){
  const key=i=>[state.scores[i],...tiebreak.map(k=>{
    if(k==='kills')return fstats[i].kills;
    if(k==='-deaths')return -fstats[i].deaths;
    if(k==='survival')return fstats[i].aliveRounds??fstats[i].rounds-fstats[i].deaths;
    return 0;})];
  const keys=SIDES.map(key);
  const better=(a,b)=>{const ka=keys[a],kb=keys[b];
    for(let j=0;j<ka.length;j++){if(ka[j]!==kb[j])return ka[j]>kb[j];}return false;};
  const equal=(a,b)=>keys[a].every((v,j)=>v===keys[b][j]);
  const order=SIDES.slice().sort((a,b)=>better(a,b)?-1:better(b,a)?1:0);
  const ranks=new Array(SEATS);let rank=1;
  for(const [pos,seat] of order.entries()){
    if(pos>0&&!equal(seat,order[pos-1]))rank=pos+1;
    ranks[seat]=rank;
  }
  const tiedTop=order.filter(s=>equal(s,order[0]));
  return {ranks,winner:tiedTop.length===1?order[0]:null};
}

export async function playJob({job,seats,seeds,cap}){
  const cfg=scoring();
  const rounds=cap;
  const config={players:SEATS,rounds,seed:job.map.terrain};
  const state=createMatch(config);
  const stats=seats.map(()=>({calls:0,totalMs:0,maxMs:0,timeouts:0,errors:0,disabled:false}));
  const codes=seats.map(()=>[]);
  const bots=[];
  for(const [i,entry] of seats.entries()){
    const seatSeed=(seeds?seeds[i]:0)>>>0;
    let bot;
    try{bot=loadBot(entry.code,makeRandomFn(seatSeed));}
    catch(err){throw new Error('启动故障：席 '+i+' '+String(err&&err.message||err).slice(0,160));}
    const r=bot.call('reset',json({seat:i,players:SEATS,rounds,actEvery:1,rulesVersion:RULES_VERSION}),null,RESET_MS);
    if(!r.ok)throw new Error('启动故障：席 '+i+' reset '+(r.timeout?'超时':'抛错')+' '+String(r.error||''));
    bots.push(bot);
  }
  const events=[],checkpoints=[];
  const maxTicks=rounds*(RULES.roundMaxTicks+RULES.postRoundTicks+10)+10;
  let lastRound=0;
  while(!state.over&&state.tick<maxTicks){
    if(state.round!==lastRound){
      const payload=mazePayload(state.maze);
      for(const bot of bots)bot.setMaze(payload);
      lastRound=state.round;
    }
    const acts=new Array(SEATS).fill(0);
    for(let i=0;i<SEATS;i++){
      if(!state.tanks[i].alive)continue;
      const st=stats[i];
      if(st.disabled)continue;
      const view=getView(state,i);
      const t0=performance.now();
      const r=bots[i].call('act',viewPayload(view),i,STEP_MS);
      const ms=performance.now()-t0;
      st.calls++;st.totalMs+=ms;if(ms>st.maxMs)st.maxMs=ms;
      if(!r.ok){
        if(r.timeout){st.timeouts++;events.push({tick:state.tick,type:'botTimeout',seat:i,ms:Math.round(ms*100)/100,discarded:true});
          if(st.timeouts>MAX_TIMEOUTS){st.disabled=true;events.push({tick:state.tick,type:'botDisabled',seat:i,reason:'too many timeouts'});}}
        else{st.errors++;events.push({tick:state.tick,type:'botError',seat:i,error:r.error});
          if(st.errors>MAX_ERRORS){st.disabled=true;events.push({tick:state.tick,type:'botDisabled',seat:i,reason:'too many errors'});}}
        continue;
      }
      acts[i]=sanitizeAction(r.value);
    }
    for(let i=0;i<SEATS;i++)codes[i].push(CODE[acts[i]]);
    const evs=step(state,acts);
    for(const e of evs)events.push({tick:state.tick,...e});
    if(state.tick%200===0)checkpoints.push([state.tick,hashState(state)]);
  }
  if(!state.over)throw new Error('对局未在硬上限内结束（引擎异常）');
  checkpoints.push([state.tick,hashState(state)]);
  for(const [i,st] of stats.entries())
    if(st.disabled)throw new Error('席 '+i+' 回合 '+state.tick+' bot 被禁用：'+(st.errors>MAX_ERRORS?'too many errors':'too many timeouts'));
  const fstats=fightStats(events,SEATS);
  const {ranks,winner}=rankSeats(state,fstats,cfg.tiebreak||['kills','-deaths','survival']);
  const meta={schema:'cricket-arena/maze-ffa-replay/1',set:job.map.size,seed:config.seed,rounds,
    turns:state.tick,winner,reason:'rounds-complete',ranks,
    alive:state.tanks.map((t,i)=>t.alive?i:-1).filter(i=>i>=0),
    scores:state.scores.slice(),roundResults:state.roundResults.slice(),finalHash:hashState(state),
    fight:fstats,
    botStats:stats.map(x=>({calls:x.calls,avgMs:x.calls?+(x.totalMs/x.calls).toFixed(4):0,maxMs:+x.maxMs.toFixed(3),
      timeouts:x.timeouts,errors:x.errors,disabled:x.disabled})),
    entrants:seats.map(e=>({id:e.id,name:e.name,sha256:e.sha256})),seats:seats.map(e=>e.id),
    faults:stats.map(x=>x.errors+x.timeouts)};
  return {format:'maze-tanks-replay',formatVersion:1,rulesVersion:RULES_VERSION,schema:meta.schema,
    seed:config.seed,config,actEvery:1,bots:seats.map(e=>e.id),ticks:state.tick,
    actions:codes.map(c=>c.join('')),events,checkpoints,
    result:{scores:state.scores.slice(),winner:state.winner,roundResults:state.roundResults.slice(),finalHash:meta.finalHash},
    meta,moves:codes.map(c=>c.join('')),frames:[]};
}

export function verifyReplay(replay){
  const m=replay?.meta||{};
  if(m.schema!=='cricket-arena/maze-ffa-replay/1'||replay.format!=='maze-tanks-replay')
    throw new Error('不是 maze-ffa 回放');
  const res=replayMatch({format:replay.format,rulesVersion:replay.rulesVersion,seed:replay.seed,
    config:replay.config,actEvery:1,ticks:replay.ticks,actions:replay.actions,checkpoints:replay.checkpoints,
    result:replay.result});
  if(!res.ok)throw new Error('回放复核失败：'+res.reason);
  return {turns:m.turns,winner:m.winner,reason:m.reason,ranks:m.ranks,alive:m.alive,
    faults:m.faults||[0,0,0,0],
    actions_sha256:sha(json(replay.actions)),terminal_sha256:sha(json(replay.result.finalHash))};
}

// 终端视图：把回放重演到目标 tick，画 ASCII 迷宫（墙 #、车 Ⓐ-Ⓓ、弹 •、道具 ◇）。
export function viewFrame(replay,tick,seat){
  const want=Math.max(0,tick??0);
  let seen=null;
  const res=replayMatch({format:replay.format,rulesVersion:replay.rulesVersion,seed:replay.seed,
    config:replay.config,actEvery:1,ticks:Math.min(want,replay.ticks),actions:replay.actions,
    checkpoints:[],result:{finalHash:''}},{onTick:s=>{if(s.tick===want)seen=s;}});
  if(!seen)seen=res.state;
  if(!seen)return {title:'maze-ffa',summary:'tick 超出回放范围',ascii:''};
  const s=seen,mz=s.maze,cell=mz.cell,cols=mz.cols,rows=mz.rows;
  const W=cols*3+1,H=rows*2+1;
  const canvas=Array.from({length:H},()=>Array(W).fill(' '));
  const put=(x,y,ch)=>{const cy=Math.min(H-1,Math.round(y/cell*2)),cx=Math.min(W-1,Math.round(x/cell*3));
    if(cy>=0&&cx>=0)canvas[cy][cx]=ch;};
  for(const [x0,y0,x1,y1] of mz.walls){
    for(let y=Math.round(y0/cell*2);y<=Math.round(y1/cell*2);y++)
      for(let x=Math.round(x0/cell*3);x<=Math.round(x1/cell*3);x++)
        if(y>=0&&y<H&&x>=0&&x<W)canvas[y][x]='#';
  }
  for(const c of s.crates)put(c.x,c.y,'◇');
  for(const sh of s.shots)put(sh.x,sh.y,'•');
  for(const m of s.mines)put(m.x,m.y,'◌');
  const TAG=['A','B','C','D'];
  for(const [i,t] of s.tanks.entries())if(t.alive)put(t.x,t.y,TAG[i]);
  const summary='tick '+s.tick+' 回合 '+s.round+'/'+s.config.rounds+' | 胜场 '+s.scores.join(' ')+
    ' | 席 '+seat+' '+(s.tanks[seat].alive?'存活':'阵亡');
  return {title:(replay.meta?.seats||[]).join(' / ')+' @'+want,summary,
    ascii:canvas.map(r=>r.join('')).join('\n')};
}

export function timeline(replay,every=500){
  const rows=(replay.events||[]).filter(e=>e.type==='roundEnd');
  const out=[];
  for(const [t,h] of replay.checkpoints||[]){
    if(every>0&&t%every!==0)continue;
    out.push({t,hash:h});
  }
  const byTick=new Map(out.map(r=>[r.t,r]));
  const merged=[];
  for(const t of [...new Set([...out.map(r=>r.t),...rows.map(e=>e.tick)])].sort((a,b)=>a-b)){
    const row={t};
    if(byTick.has(t))row.hash=byTick.get(t).hash;
    const re=rows.find(e=>e.tick===t);
    if(re){row.round=re.round;row.roundWinner=re.winner;row.scores=re.scores;}
    merged.push(row);
  }
  return merged;
}

export function inspectInput(replay,tick,seat){
  const want=Math.max(0,Math.min(replay.ticks||0,tick??0));
  let seen=null;
  const res=replayMatch({format:replay.format,rulesVersion:replay.rulesVersion,seed:replay.seed,
    config:replay.config,actEvery:1,ticks:want,actions:replay.actions,
    checkpoints:[],result:{finalHash:''}},{onTick:s=>{if(s.tick===want)seen=s;}});
  if(!seen)seen=res.state;
  if(!seen)return {error:'tick 超出回放范围'};
  const s=seat||0;
  const view=getView(seen,s);
  const rawCode=replay.actions?.[s]?.[want]??null;
  return {tick:view.tick,round:view.round,roundTick:view.roundTick,scores:view.scores,roundKills:view.roundKills,
    me:view.me,tanks:view.tanks,shots:view.shots,mines:view.mines,crates:view.crates,chargeBeams:view.chargeBeams,
    maze:{cols:view.maze.cols,rows:view.maze.rows,cell:view.maze.cell},
    chosenActionMask:rawCode!==null?CODE.indexOf(rawCode):null};
}

export function killSummary(replay,seat=0){
  const seats=replay.meta?.seats||replay.bots||[];
  let round=0;
  const kills=[];
  const rounds=[];
  for(const e of replay.events||[]){
    if(e.type==='roundStart'){round=e.round;continue;}
    if(e.type==='kill'){
      kills.push({tick:e.tick,round,killer:e.killer,killerId:seats[e.killer]||('S'+e.killer),
        victim:e.victim,victimId:seats[e.victim]||('S'+e.victim),
        weapon:e.weapon,bounces:e.bounces||0,self:e.killer===e.victim,
        involvesSeat:e.killer===seat||e.victim===seat,
        x:Math.round(e.x||0),y:Math.round(e.y||0)});
    }
    if(e.type==='roundEnd'){
      rounds.push({round:e.round,tick:e.tick,winner:e.winner,winnerId:e.winner!==null?(seats[e.winner]||('S'+e.winner)):'draw',reason:e.reason,scores:e.scores});
    }
  }
  return {seat,seatId:seats[seat]||('S'+seat),seats,rounds,kills};
}

export function fingerprint(replay,seat){
  const f=fightStats(replay.events||[],SEATS)[seat]||{};
  const bs=(replay.meta.botStats||[])[seat]||{};
  const actStr=replay.actions?.[seat]||'';
  let moves=0,fires=0;
  for(let i=0;i<actStr.length;i++){
    const m=CODE.indexOf(actStr[i]);
    if(m>0){if((m&15)!==0)moves++;if((m&16)!==0)fires++;}
  }
  const aliveTicks=bs.calls||0;
  const moveRate=aliveTicks>0?+(moves/aliveTicks).toFixed(4):0;
  const fireRate=aliveTicks>0?+(fires/aliveTicks).toFixed(4):0;
  const firesPer1k=aliveTicks>0?+(fires*1000/aliveTicks).toFixed(1):0;
  return {turns:replay.meta.turns,calls:aliveTicks,moveRate,fireRate,fires,firesPer1k,avgMs:bs.avgMs||0,timeouts:bs.timeouts||0,
    errors:bs.errors||0,kills:f.kills||0,bounceKills:f.bounceKills||0,deaths:f.deaths||0,
    selfDeaths:f.selfDeaths||0,selfByWeapon:f.selfByWeapon||{},
    killedByWeapon:f.killedByWeapon||{},killedByBounce:f.killedByBounce||{},
    timeoutRounds:f.timeoutRounds||0,timeoutKillWins:f.timeoutKillWins||0,
    scores:(replay.meta.scores||[])[seat]||0};
}

export function starterSource(){return `// 迷宫坦克 bot：export function act(view, seat) -> 5-bit 动作掩码
// ACT: FWD=1 BACK=2 LEFT=4 RIGHT=8 FIRE=16；Math.random 已由席位确定性播种。
// view 含 me/tanks/shots/mines/crates/maze/scores/rules，见 MECHANICS.md。
export const name = 'starter';
let mem = null;
export function reset(info) { mem = { seat: info.seat }; }
export function act(view, seat) {
  const me = view.me;
  let mask = 1; // FWD
  const foe = view.tanks.find(t => t.alive && t.seat !== seat);
  if (foe) {
    const U = (Math.PI * 2) / 4096;
    const want = ((Math.round(Math.atan2(foe.y - me.y, foe.x - me.x) / U) % 4096) + 4096) & 4095;
    const diff = ((want - me.heading + 2048) & 4095) - 2048;
    mask |= diff > 0 ? 8 : 4;             // RIGHT/LEFT
    if (Math.abs(diff) < 160 && me.cooldown <= 0) mask |= 16; // FIRE
  }
  return mask;
}`;}
