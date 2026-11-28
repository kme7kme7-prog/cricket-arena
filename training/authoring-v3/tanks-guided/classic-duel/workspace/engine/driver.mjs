// classic-duel 驱动：v2.6 内核（ENGINE_VERSION 2.3.0）1v1 坦克。
// 席位即阵营：job.seats[0]→A、seats[1]→B，rotate 批次保证两席各打一侧；
// 不再使用 runMatch 内部的 prng 席位交换（那会破坏 rotate 的配对保证）。
import {createBattle,stepTick,buildPlayerState,snapshot} from './tank/core/sim.js';
import {judgeLives,normalizeAction} from './tank/core/judge.js';
import {GRID,TOTAL_TICKS,TERRAIN_BASE} from './tank/core/constants.js';
import {checkBotSource} from './tank/sandbox/sandbox-check.js';
import {createStrictLocalAdapter} from './tank/runner/strict-adapter.js';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';

export const VARIANT='cricket-arena/tank-duel-2.3.0';
export const SEATS=2;
export const MAPS=['m1','m2','m3'];
export const CAPS=[600,TOTAL_TICKS];
export const SIDES=['A','B'];
const sha=data=>createHash('sha256').update(data).digest('hex');
const json=JSON.stringify;

export function mapSeed(seed){return seed>>>0;}
export function initialDigest({size,seed,cap}){return sha(json({variant:VARIANT,map:size,seed:seed>>>0,cap}));}
export function checkSource(text){return checkBotSource(text);}

const TERRAIN=['·','▒','▓','≈','░','◎'];
function errorOf(err,seat,tick,kind){
  const msg=String(err&&err.message||err).slice(0,200);
  const timeout=err&&err.code==='timeout';
  if(kind==='load')return new Error('启动故障：席 '+seat+' '+msg);
  if(timeout)return new Error('席 '+seat+' 回合 '+tick+' 决策超时：'+msg);
  if(/违反参赛合同|非法/.test(msg))return new Error('席 '+seat+' 回合 '+tick+' 非法动作：'+msg);
  return new Error('席 '+seat+' 回合 '+tick+' 技术故障：'+msg);
}

export async function playJob({job,seats,cap}){
  const state=createBattle(job.map.size,'classic');
  state.seed=job.map.terrain>>>0;
  const adapters=[];
  for(const [i,entry] of seats.entries()){
    try{adapters.push(createStrictLocalAdapter(entry.code));}
    catch(err){throw errorOf(err,i,0,'load');}
  }
  const moves=[],frames=[],events=[];
  const stats=SIDES.map(()=>({calls:0,totalMs:0,maxMs:0}));
  frames.push(snapshot(state,[],[]));
  let result='',reason='';
  try{
    while(state.tick<cap&&!result){
      const actions=[];
      for(const [i,side] of SIDES.entries()){
        let raw;
        const t0=performance.now();
        try{raw=normalizeAction(adapters[i].decide(buildPlayerState(state,side)));}
        catch(err){throw errorOf(err,i,state.tick+1,'decide');}
        const dt=performance.now()-t0;
        stats[i].calls++;stats[i].totalMs+=dt;if(dt>stats[i].maxMs)stats[i].maxMs=dt;
        actions.push(raw);
      }
      const stepped=stepTick(state,actions[0],actions[1]);
      moves.push(actions);
      for(const e of stepped.events)events.push(e);
      const frame=stepped.frame;
      delete frame.map;   // 0 帧已含初始地图，后续帧只存变化实体
      frames.push(frame);
      if(stepped.end){result=stepped.end.result;reason=stepped.end.reason;break;}
      state.tick+=1;
    }
    if(!result){const timed=judgeLives(state.tanks.A.lives,state.tanks.B.lives);result=timed.result;reason='turn-limit';}
  }finally{for(const a of adapters)a.dispose?.();}
  const winner=result==='draw'?null:(result==='A'?0:1);
  const ranks=result==='draw'?[1,1]:(result==='A'?[1,2]:[2,1]);
  const alive=SIDES.map((s,i)=>state.tanks[s].lives>0?i:-1).filter(i=>i>=0);
  const botStats=stats.map(s=>({calls:s.calls,avgMs:s.calls?+(s.totalMs/s.calls).toFixed(2):0,maxMs:+s.maxMs.toFixed(2),timeouts:0,errors:0,disabled:false}));
  const meta={schema:'cricket-arena/tank-duel-replay/1',mapId:job.map.size,seed:state.seed,turns:frames.length-1,
    winner,reason:reason==='ticks'?'turn-limit':reason,ranks,alive,botStats,
    entrants:seats.map(e=>({id:e.id,name:e.name,sha256:e.sha256})),seats:seats.map(e=>e.id),faults:[0,0]};
  return {schema:'cricket-arena/tank-duel-replay/1',meta,moves,frames,events};
}

export function verifyReplay(replay){
  const m=replay?.meta||{};
  if(m.schema!=='cricket-arena/tank-duel-replay/1')throw new Error('不是 tank-duel 回放');
  if(!Array.isArray(replay.moves)||!Array.isArray(replay.frames)||replay.frames.length!==replay.moves.length+1)
    throw new Error('回放帧/动作长度不符');
  const state=createBattle(m.mapId,'classic');state.seed=m.seed>>>0;
  const first=snapshot(state,[],[]);
  for(const k of Object.keys(first))assertDeep(frames0(first),replay.frames[0],'初始帧不符');
  for(const [t,act] of replay.moves.entries()){
    const stepped=stepTick(state,act[0],act[1]);
    const frame=stepped.frame;delete frame.map;
    for(const k of Object.keys(frame))assertDeep(frame[k],replay.frames[t+1][k],'回放第 '+(t+1)+' 帧不符：'+k);
    if(stepped.end)break;
    state.tick+=1;
  }
  return {turns:m.turns,winner:m.winner,reason:m.reason,ranks:m.ranks,alive:m.alive,
    faults:m.faults||[0,0],
    actions_sha256:sha(json(replay.moves)),terminal_sha256:sha(json(replay.frames.at(-1)))};
}
function frames0(s){return {tick:s.tick,map:s.map,tanks:s.tanks,bases:s.bases,bullets:s.bullets,brickBreaks:s.brickBreaks,traces:s.traces};}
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
  for(const [i,side] of SIDES.entries()){
    const tank=frame.tanks[side];
    if(tank&&tank.onField)for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
      if(canvas[tank.y+dy])canvas[tank.y+dy][tank.x+dx]=i===seat?'◆':(side==='A'?'Ⓐ':'Ⓑ');
    }
    const base=frame.bases[side];
    if(base&&base.hp>0)canvas[base.y][base.x]='♁';
  }
  for(const b of frame.bullets||[])if(canvas[b.y])canvas[b.y][b.x]='•';
  const rows=canvas.map(r=>r.join('')).join('\n');
  const s=seat||0;
  const self=frame.tanks[SIDES[s]]||frame.tanks.A;
  const foe=frame.tanks[SIDES[1-s]]||frame.tanks.B;
  const fmt=tk=>tk.onField?`(${tk.x},${tk.y})${DIR_ARROW[tk.dir]||'?'}`:`off(r${tk.respawnTicks})`;
  const summary='tick '+t+' | 席 '+s+'('+SIDES[s]+') '+fmt(self)+' 命 '+self.lives+' 冷却 '+self.fireCooldown+
    ' | 敌('+SIDES[1-s]+') '+fmt(foe)+' 命 '+foe.lives+
    ' | 基地 A '+frame.bases.A.hp+' B '+frame.bases.B.hp+' | dir:0↑1→2↓3← | '+(replay.meta.reason||'');
  return {title:(replay.meta.seats||[]).join(' / ')+' @'+t,summary,ascii:rows};
}

export function inspectInput(replay,tick,seat){
  const m=replay?.meta||{};
  const moves=replay?.moves||[];
  const target=Math.max(0,Math.min(Math.max(0,moves.length-1),tick??0));
  const state=createBattle(m.mapId,'classic');
  state.seed=(m.seed||0)>>>0;
  for(let t=0;t<target&&t<moves.length;t++){
    const stepped=stepTick(state,moves[t][0],moves[t][1]);
    if(stepped.end)break;
    state.tick+=1;
  }
  const s=seat||0;
  const view=buildPlayerState(state,SIDES[s]);
  const {map,...rest}=view;
  return {...rest,map:`${map.length}x${map[0].length} (omitted)`,chosenAction:moves[target]?.[s]??null};
}

export function timeline(replay,every=60){
  const out=[];
  for(const [t,frame] of replay.frames.entries()){
    if(t%every&&t!==replay.frames.length-1)continue;
    out.push({t,seats:SIDES.map((s,i)=>({seat:i,lives:frame.tanks[s].lives,onField:frame.tanks[s].onField,
      baseHp:frame.bases[s].hp,x:frame.tanks[s].x,y:frame.tanks[s].y,dir:frame.tanks[s].dir}))});
  }
  return out;
}

export function fingerprint(replay,seat){
  const moves=replay.moves||[];
  let fires=0,moved=0;
  for(const act of moves){if(act[seat].fire)fires++;if(act[seat].move!=='stay')moved++;}
  const last=replay.frames.at(-1);
  const mySide=SIDES[seat],foeSide=SIDES[1-seat];
  const ev=replay.events||[];
  const kills=ev.filter(e=>e.kind==='death'&&e.side===foeSide).length;
  const deaths=ev.filter(e=>e.kind==='death'&&e.side===mySide).length;
  return {turns:moves.length,fires,fireRate:moves.length?fires/moves.length:0,
    moves:moved,moveRate:moves.length?moved/moves.length:0,kills,deaths,
    enemyBaseDamage:5-last.bases[foeSide].hp,ownBaseDamage:5-last.bases[mySide].hp,
    selfLives:last.tanks[mySide].lives,foeLives:last.tanks[foeSide].lives};
}

export function starterSource(){return `// 双人坦克 bot：同步 decide(state) -> {move, fire, intent?}
// move ∈ up/right/down/left/stay；fire 为布尔；intent 仅标注，可省略。
// state 字段见 MECHANICS.md：self/enemy/base/enemyBase/radar/baseRadar。
const DIRS = ['up','right','down','left'];
function decide(state) {
  const me = state.self, foe = state.radar.tanks[0];
  if (foe) {
    // 面向敌人粗略方向开火，侧移躲开正对炮线。
    const dx = foe.x - me.x, dy = foe.y - me.y;
    const fire = Math.abs(dx) <= 1 || Math.abs(dy) <= 1;
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    return { move, fire, intent: 'pursue' };
  }
  return { move: DIRS[state.tick % 4], fire: false, intent: 'advance' };
}`;}
