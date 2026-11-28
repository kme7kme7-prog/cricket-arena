// classic-brawl 驱动：登记原版 2.6.0 四人乱斗内核。
// 席位即阵营：job.seats[i]→BRAWL_SIDES[i]，rotate 批次实现精确 4 席 paired A/B；
// 不使用 runBrawl 内部的 prng 槽位洗牌（那会让同批 4 局的席位语义不确定）。
import {createBrawl,stepBrawl,buildBrawlPlayerState,snapshotBrawl,rankBrawl,brawlZone,BRAWL_SIDES,BRAWL_VERSION} from './tank/core/brawl.js';
import {normalizeAction} from './tank/core/judge.js';
import {checkBotSource} from './tank/sandbox/sandbox-check.js';
import {createStrictLocalAdapter} from './tank/runner/strict-adapter.js';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';

export const VARIANT='cricket-arena/tank-brawl-2.6.0';
export const SEATS=4;
export const MAPS=['crossroads','islands','ruins'];
export const CAPS=[600];
export const SIDES=BRAWL_SIDES;
const sha=data=>createHash('sha256').update(data).digest('hex');
const json=JSON.stringify;

export function mapSeed(seed){return seed>>>0;}
export function initialDigest({size,seed,cap}){return sha(json({variant:VARIANT,map:size,seed:seed>>>0,cap}));}
export function checkSource(text){return checkBotSource(text);}

const TERRAIN=['·','▒','▓','≈','░','◎'];
const TAG=['Ⓐ','Ⓑ','Ⓒ','Ⓓ'];
function errorOf(err,seat,tick,kind){
  const msg=String(err&&err.message||err).slice(0,200);
  const timeout=err&&err.code==='timeout';
  if(kind==='load')return new Error('启动故障：席 '+seat+' '+msg);
  if(timeout)return new Error('席 '+seat+' 回合 '+tick+' 决策超时：'+msg);
  if(/违反参赛合同|非法/.test(msg))return new Error('席 '+seat+' 回合 '+tick+' 非法动作：'+msg);
  return new Error('席 '+seat+' 回合 '+tick+' 技术故障：'+msg);
}

export async function playJob({job,seats,cap}){
  const state=createBrawl(job.map.size,job.map.terrain>>>0);
  const adapters=[];
  for(const [i,entry] of seats.entries()){
    try{adapters.push(createStrictLocalAdapter(entry.code));}
    catch(err){throw errorOf(err,i,0,'load');}
  }
  const moves=[],frames=[],events=[];
  const stats=SIDES.map(()=>({calls:0,totalMs:0,maxMs:0}));
  frames.push(snapshotBrawl(state,[],[]));
  let end=null;
  try{
    while(state.tick<cap&&!end){
      const actions={};
      for(const [i,id] of SIDES.entries()){
        let raw={move:'stay',fire:false};
        if(state.tanks[id].onField){
          const t0=performance.now();
          try{raw=normalizeAction(adapters[i].decide(buildBrawlPlayerState(state,id)));}
          catch(err){throw errorOf(err,i,state.tick+1,'decide');}
          const dt=performance.now()-t0;
          stats[i].calls++;stats[i].totalMs+=dt;if(dt>stats[i].maxMs)stats[i].maxMs=dt;
        }
        actions[id]=raw;
      }
      const stepped=stepBrawl(state,actions);
      moves.push(SIDES.map(id=>actions[id]));
      for(const e of stepped.events)events.push(e);
      const frame=stepped.frame;delete frame.map;
      frames.push(frame);
      if(stepped.end){end=stepped.end;break;}
      state.tick++;
    }
    if(!end){end={reason:'ticks',ranking:rankBrawl(state),winners:[],result:'draw'};}
  }finally{for(const a of adapters)a.dispose?.();}
  // 席位→阵营一一对应：rankBrawl 输出按阵营，转回席位次序。
  const ranking=end.ranking||rankBrawl(state);
  const ranks=SIDES.map(id=>{const row=ranking.find(r=>r.id===id);return row?row.rank:4;});
  const winners=(end.winners||[]).filter(w=>SIDES.includes(w)).map(w=>SIDES.indexOf(w));
  const winner=winners.length===1?winners[0]:null;
  const alive=SIDES.map((id,i)=>state.tanks[id].lives>0?i:-1).filter(i=>i>=0);
  const botStats=stats.map(s=>({calls:s.calls,avgMs:s.calls?+(s.totalMs/s.calls).toFixed(2):0,maxMs:+s.maxMs.toFixed(2),timeouts:0,errors:0,disabled:false}));
  const meta={schema:'cricket-arena/tank-brawl-replay/1',mapId:job.map.size,seed:state.seed,turns:frames.length-1,
    winner,reason:end.reason==='ticks'?'turn-limit':end.reason,ranks,alive,botStats,
    scores:SIDES.map(id=>state.scores[id]),
    entrants:seats.map(e=>({id:e.id,name:e.name,sha256:e.sha256})),seats:seats.map(e=>e.id),faults:[0,0,0,0]};
  return {schema:'cricket-arena/tank-brawl-replay/1',meta,moves,frames,events};
}

export function verifyReplay(replay){
  const m=replay?.meta||{};
  if(m.schema!=='cricket-arena/tank-brawl-replay/1')throw new Error('不是 tank-brawl 回放');
  if(!Array.isArray(replay.moves)||!Array.isArray(replay.frames)||replay.frames.length!==replay.moves.length+1)
    throw new Error('回放帧/动作长度不符');
  const state=createBrawl(m.mapId,m.seed>>>0);
  assertDeep(frames0(state),replay.frames[0],'初始帧不符');
  for(const [t,act] of replay.moves.entries()){
    const actions=Object.fromEntries(SIDES.map((id,i)=>[id,act[i]]));
    const stepped=stepBrawl(state,actions);
    const frame=stepped.frame;delete frame.map;
    for(const k of Object.keys(frame))assertDeep(frame[k],replay.frames[t+1][k],'回放第 '+(t+1)+' 帧不符：'+k);
    if(stepped.end)break;
    state.tick++;
  }
  return {turns:m.turns,winner:m.winner,reason:m.reason,ranks:m.ranks,alive:m.alive,
    faults:m.faults||[0,0,0,0],
    actions_sha256:sha(json(replay.moves)),terminal_sha256:sha(json(replay.frames.at(-1)))};
}
function frames0(s){const f=snapshotBrawl(s,[],[]);return f;}
function assertDeep(a,b,msg){if(json(a)!==json(b))throw new Error(msg);}

function rebuildMap(replay,tick){
  const base=replay.frames[0].map.map(r=>r.slice());
  for(let i=1;i<=tick&&i<replay.frames.length;i++)
    for(const cell of replay.frames[i].brickBreaks||[])if(base[cell.y]&&base[cell.y][cell.x]!==undefined)base[cell.y][cell.x]=0;
  return base;
}

const DIR_ARROW=['↑','→','↓','←'];

export function viewFrame(replay,tick,seat){
  const t=Math.max(0,Math.min(replay.frames.length-1,tick??0));
  const frame=replay.frames[t],map=rebuildMap(replay,t);
  const canvas=map.map(row=>row.map(c=>TERRAIN[c]??'?'));
  const zone=brawlZone(frame.tick);
  for(let y=zone.min;y<=zone.max+1&&y<26;y++)for(let x=zone.min;x<=zone.max+1&&x<26;x++){
    if(canvas[y]&&(canvas[y][x]==='·'))canvas[y][x]=',';
  }
  for(const [i,id] of SIDES.entries()){
    const tank=frame.tanks[id];
    if(tank&&tank.onField)for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)
      if(canvas[tank.y+dy])canvas[tank.y+dy][tank.x+dx]=TAG[i];
  }
  for(const b of frame.bullets||[])if(canvas[b.y])canvas[b.y][b.x]='•';
  const rows=canvas.map(r=>r.join('')).join('\n');
  const me=SIDES[seat||0],tk=frame.tanks[me];
  const summary='tick '+frame.tick+' | 席 '+(seat||0)+'('+me+') 命 '+tk.lives+' 甲 '+tk.hp+' | '+
    SIDES.map(id=>{
      const ft=frame.tanks[id];
      return id+':'+ft.lives+'命'+(ft.onField?`(${ft.x},${ft.y})${DIR_ARROW[ft.dir]||'?'}`:' ×');
    }).join(' ')+
    ' | dir:0↑1→2↓3← | 缩圈 '+JSON.stringify(zone);
  return {title:(replay.meta.seats||[]).join(' / ')+' @'+frame.tick,summary,ascii:rows};
}

export function inspectInput(replay,tick,seat){
  const m=replay?.meta||{};
  const moves=replay?.moves||[];
  const target=Math.max(0,Math.min(Math.max(0,moves.length-1),tick??0));
  const state=createBrawl(m.mapId,(m.seed||0)>>>0);
  for(let t=0;t<target&&t<moves.length;t++){
    const actions=Object.fromEntries(SIDES.map((id,i)=>[id,moves[t][i]]));
    const stepped=stepBrawl(state,actions);
    if(stepped.end)break;
    state.tick+=1;
  }
  const s=seat||0;
  const view=buildBrawlPlayerState(state,SIDES[s]);
  const {map,...rest}=view;
  return {...rest,map:`${map.length}x${map[0].length} (omitted)`,chosenAction:moves[target]?.[s]??null};
}

export function timeline(replay,every=60){
  const out=[];
  for(const [t,frame] of replay.frames.entries()){
    if(t%every&&t!==replay.frames.length-1)continue;
    out.push({t,seats:SIDES.map((id,i)=>({seat:i,lives:frame.tanks[id].lives,hp:frame.tanks[id].hp,
      onField:frame.tanks[id].onField,points:(frame.scores&&frame.scores[id]&&frame.scores[id].points)||0,
      kills:(frame.scores&&frame.scores[id]&&frame.scores[id].kills)||0}))});
  }
  return out;
}

export function fingerprint(replay,seat){
  const moves=replay.moves||[],id=SIDES[seat],last=replay.frames.at(-1);
  let fires=0,moved=0;
  for(const act of moves){if(act[seat].fire)fires++;if(act[seat].move!=='stay')moved++;}
  const ev=replay.events||[];
  const kills=ev.filter(e=>e.kind==='death'&&e.side!==id).length;
  const deaths=ev.filter(e=>e.kind==='death'&&e.side===id).length;
  const zoneDeaths=ev.filter(e=>e.kind==='zoneHit'&&e.side===id).length;
  const sc=replay.meta.scores?.[seat]||{};
  return {turns:moves.length,fires,fireRate:moves.length?fires/moves.length:0,
    moves:moved,moveRate:moves.length?moved/moves.length:0,
    kills:sc.kills??kills,deaths:sc.deaths??deaths,zoneHits:zoneDeaths,
    points:sc.points??0,alive:last.tanks[id].lives>0};
}

export function starterSource(){return `// 四人乱斗 bot：同步 decide(state) -> {move, fire, intent?}
// move ∈ up/right/down/left/stay；state 含 self/opponents/scoreboard/radar/arena，见 engine/API.md。
const DIRS = ['up','right','down','left'];
function decide(state) {
  const me = state.self, zone = state.arena && state.arena.safeZone;
  if (zone && (me.x < zone.min || me.y < zone.min || me.x + 1 > zone.max || me.y + 1 > zone.max)) {
    // 优先回到安全区中心方向。
    const cx = (zone.min + zone.max) / 2, cy = cx;
    return { move: Math.abs(cx - me.x) > Math.abs(cy - me.y) ? (me.x < cx ? 'right' : 'left') : (me.y < cy ? 'down' : 'up'),
      fire: false, intent: 'retreat' };
  }
  const foe = state.radar && state.radar.tanks && state.radar.tanks[0];
  if (foe) {
    const dx = foe.x - me.x, dy = foe.y - me.y;
    const fire = Math.abs(dx) <= 1 || Math.abs(dy) <= 1;
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    return { move, fire, intent: 'pursue' };
  }
  return { move: DIRS[state.tick % 4], fire: false, intent: 'advance' };
}`;}
