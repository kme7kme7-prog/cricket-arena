import {runBrawl,createBrawl,snapshotBrawl,BRAWL_SIDES,rankBrawl} from '../core/brawl.js';
import {BRAWL_MAPS} from '../core/brawl-maps.js';
import {createWorkerAdapter} from '../sandbox/bot-worker.js';
import {checkBotSource} from '../sandbox/sandbox-check.js';
import {validateBrawlReplay} from '../runner/brawl-replay.js';
import {createBrawlRenderer,COLORS} from './brawl-render.js';
import {createBrawlAudio} from './brawl-audio.js';
import {PRACTICE_BOTS,PRACTICE_DEFAULTS} from '../bots/brawl-roster.js';

const $=s=>document.querySelector(s),roles=PRACTICE_BOTS;
const INTENTS={advance:'转移寻敌',flank:'绕侧交锋',hold:'占位控场',pursue:'追击目标',retreat:'脱离危险',resupply:'争抢补给',defend:'防守',siege:'进攻'};
const renderer=createBrawlRenderer($('#board')),slots=[];
const audio=createBrawlAudio();
let replay=null,idx=0,fraction=0,playing=false,job=null,closedEnd=false,lastTime=performance.now(),lastHud=-1;
let preview=snapshotBrawl(createBrawl()),names=Object.fromEntries(BRAWL_SIDES.map((id,i)=>[id,roles.find(r=>r.id===PRACTICE_DEFAULTS[i]).name]));
let eventNodes=[],eventCount=-1,fxByTick=new Map();
$('#boot').hidden=true;
$('#sound').addEventListener('click',async()=>{try{const on=await audio.toggle();$('#sound').textContent=on?'音效开':'音效关';$('#sound').setAttribute('aria-pressed',String(on));}catch(e){showError(e);}});
if(matchMedia('(max-width:760px)').matches)$('#setupDetails').open=false;
for(let i=0;i<4;i++){
 const el=document.createElement('div');el.className='entrant';
 el.innerHTML=`<div class="slot"><span>参赛者 ${i+1}</span><button type="button" class="import">导入 JS</button></div><select aria-label="参赛者 ${i+1} 策略"></select><input class="bot-name" aria-label="参赛者 ${i+1} 名称" maxlength="32"><small></small><textarea aria-label="参赛者 ${i+1} 源码" hidden spellcheck="false"></textarea><input class="file" type="file" accept=".js" hidden>`;
 const select=el.querySelector('select'),input=el.querySelector('.bot-name'),code=el.querySelector('textarea'),file=el.querySelector('.file');
 for(const role of roles)select.add(new Option(`${role.name} · ${role.id}`,role.id));select.add(new Option('自定义单文件 bot','custom'));
 const initial=roles.find(r=>r.id===PRACTICE_DEFAULTS[i]);select.value=initial.id;input.value=initial.name;
 const update=()=>{const r=roles.find(r=>r.id===select.value);el.querySelector('small').textContent=r?.desc||'普通同步 decide(state)，使用四人接口';code.hidden=!!r;if(r)input.value=r.name;syncConfig();};
 select.addEventListener('change',update);input.addEventListener('input',syncConfig);code.addEventListener('input',syncConfig);
 el.querySelector('.import').addEventListener('click',()=>file.click());
 file.addEventListener('change',async()=>{try{const f=file.files[0];if(!f)return;if(f.size>65536)throw new Error('bot 文件不能超过 64KB');const src=await f.text(),check=checkBotSource(src);if(!check.ok)throw new Error(check.error);code.value=src;select.value='custom';update();input.value=f.name.replace(/\.js$/i,'').slice(0,32);syncConfig();}catch(e){showError(e);}finally{file.value='';}});
 el.querySelector('small').textContent=initial.desc;$('#entrants').append(el);slots.push({el,select,input,code});
}
for(const map of BRAWL_MAPS)$('#map').add(new Option(map.name,map.id));
for(const id of BRAWL_SIDES){const el=document.createElement('div');el.className='card';el.style.setProperty('--c',COLORS[id]);el.id=`card${id}`;
 el.innerHTML=`<div class="name"><b>${id}</b><span></span></div><div class="score"><div><strong>0</strong><small> 分</small></div><span class="lives"></span></div><div class="armor"><i></i><i></i></div><div class="intent">准备入场</div>`;$('#cards').append(el);}
const hash=new URLSearchParams(location.hash.slice(1));
if(BRAWL_MAPS.some(m=>m.id===hash.get('map')))$('#map').value=hash.get('map');
if(/^\d+$/.test(hash.get('seed')||''))$('#seed').value=hash.get('seed');
for(let i=0;i<4;i++)if(roles.some(r=>r.id===hash.get(`p${i+1}`))){const role=roles.find(r=>r.id===hash.get(`p${i+1}`));slots[i].select.value=role.id;slots[i].input.value=role.name;slots[i].el.querySelector('small').textContent=role.desc;}
function showError(e){$('#error').textContent=e.message||String(e);$('#setupDetails').open=true;}
function readSeed(){const n=Number($('#seed').value);if(!Number.isInteger(n)||n<0||n>4294967295)throw new Error('种子必须为 0～4294967295 的整数');return n;}
function syncConfig(){
 $('#mapDesc').textContent=BRAWL_MAPS.find(m=>m.id===$('#map').value)?.desc||'';
 if(!replay){preview=snapshotBrawl(createBrawl($('#map').value||'crossroads',Number($('#seed').value)||2));lastHud=-1;}
 const h=new URLSearchParams({map:$('#map').value,seed:$('#seed').value});slots.forEach((s,i)=>h.set(`p${i+1}`,s.select.value));history.replaceState(null,'','#'+h);
}
$('#map').addEventListener('change',syncConfig);$('#seed').addEventListener('change',syncConfig);
$('#randomSeed').addEventListener('click',()=>{$('#seed').value=String(crypto.getRandomValues(new Uint32Array(1))[0]);syncConfig();});
$('#mode').addEventListener('change',()=>{location.href=`./#mode=${$('#mode').value}`;});
function lock(yes){for(const el of document.querySelectorAll('.setup button,.setup input,.setup select,.setup textarea,#mode'))el.disabled=yes;$('#cancel').hidden=!yes;$('#cancel').disabled=false;$('#save').disabled=yes||!replay;}
async function source(slot){if(slot.select.value==='custom')return slot.code.value;const r=await fetch(`./src/bots/brawl-${slot.select.value}.js`);if(!r.ok)throw new Error('示例 bot 加载失败');return r.text();}
async function start(){
 if(job)return;$('#error').textContent='';let seed;try{seed=readSeed();}catch(e){showError(e);return;}
 const controller=new AbortController();job=controller;playing=false;lock(true);$('#loading').hidden=false;$('#progress').textContent='0 / 600 拍';$('#end').hidden=true;syncPlay();
 try{
  const sources=await Promise.all(slots.map(source));for(let i=0;i<4;i++){const check=checkBotSource(sources[i]);if(!check.ok)throw new Error(`参赛者 ${i+1}：${check.error}`);}
  const captured=slots.map((s,i)=>s.input.value.trim()||`参赛者 ${i+1}`);
  const r=await runBrawl({mapId:$('#map').value,seed,botSources:sources,adapterFactory:createWorkerAdapter,signal:controller.signal,onProgress:t=>{if(t%10===0)$('#progress').textContent=`${t+1} / 600 拍`;}});
  r.names=Object.fromEntries(BRAWL_SIDES.map(id=>[id,captured[r.meta.seatSlots[id]]]));install(r);if(matchMedia('(max-width:760px)').matches){$('#setupDetails').open=false;$('#stage').scrollIntoView({block:'start'});}
 }catch(e){showError(e.code==='cancelled'?new Error('已取消，可以调整阵容后重开。'):e);}
 finally{job=null;lock(false);$('#loading').hidden=true;}
}
$('#start').addEventListener('click',start);$('#cancel').addEventListener('click',()=>job?.abort());
function install(r){
 validateBrawlReplay(r);replay=r;names=r.names||Object.fromEntries(BRAWL_SIDES.map(id=>[id,`参赛者 ${r.meta.seatSlots[id]+1}`]));
 $('#map').value=r.meta.mapId;$('#seed').value=String(r.meta.seed);syncConfig();
 $('#setupDetails summary').firstChild.textContent='新开对局阵容 ';
 $('#radarAt').textContent=r.meta.engineVersion==='2.5.0'?'45s':'50s';
 $('#radarLabel').textContent=r.meta.engineVersion==='2.5.0'?'雷达脉冲':'雷达常亮';
 $('#rulesNote').textContent=r.meta.engineVersion==='2.5.0'
  ?'旧版 2.5 回放：草丛完全隐身，45 秒起每五秒扫场两秒；到时按存活与战绩结算。'
  :'草丛近两格可被发现，开火暴露 0.8 秒；50 秒起雷达常亮。到时按存活与战绩结算。';
 idx=0;fraction=0;lastHud=-1;closedEnd=false;playing=r.frames.length>1;$('#idle').hidden=true;$('#scrub').disabled=false;$('#scrub').max=String(r.frames.length-1);$('#save').disabled=false;
 fxByTick=new Map();for(const e of r.events){if(!fxByTick.has(e.tick))fxByTick.set(e.tick,[]);fxByTick.get(e.tick).push(e);}buildEvents();syncPlay();
}
function eventText(e){return e.text.replace(/\b[A-D]\b/g,id=>names[id]||id);}
function buildEvents(){
 $('#events').replaceChildren();eventNodes=[];eventCount=-1;
 if(!replay)return;
 const fine=$('#details').checked;
 for(const e of replay.events){if(!fine&&!['frag','death','eliminated','rapid','repair','zone','phase','timeout','error','end'].includes(e.kind))continue;
  const li=document.createElement('li'),time=document.createElement('time'),text=document.createElement('span');time.textContent=`${(e.tick/10).toFixed(1)}s`;text.textContent=eventText(e);if(e.side)text.style.color=COLORS[e.side];li.append(time,text);li.hidden=true;li.addEventListener('click',()=>seek(e.tick));$('#events').append(li);eventNodes.push({e,li});
 }
}
$('#details').addEventListener('change',()=>{buildEvents();lastHud=-1;});
function syncPlay(){$('#play').textContent=playing?'Ⅱ':'▶';}
function seek(t){if(!replay||job)return;idx=Math.max(0,Math.min(replay.frames.length-1,t));fraction=0;playing=false;closedEnd=false;lastHud=-1;syncPlay();}
function toggle(){if(!replay||job)return;if(idx===replay.frames.length-1){idx=0;fraction=0;closedEnd=false;}playing=!playing;syncPlay();}
$('#play').addEventListener('click',toggle);$('#first').addEventListener('click',()=>seek(0));$('#prev').addEventListener('click',()=>seek(idx-1));$('#next').addEventListener('click',()=>seek(idx+1));$('#scrub').addEventListener('input',()=>seek(Number($('#scrub').value)));
$('#again').addEventListener('click',()=>{seek(0);playing=true;syncPlay();});$('#closeEnd').addEventListener('click',()=>{closedEnd=true;$('#end').hidden=true;});
window.addEventListener('keydown',e=>{if(e.code==='Escape'){job?.abort();return;}if(['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
 if(e.code==='Space'){e.preventDefault();e.target.blur();toggle();}else if(e.code==='ArrowLeft'){e.preventDefault();seek(idx-1);}else if(e.code==='ArrowRight'){e.preventDefault();seek(idx+1);}else if(e.code==='Home'){e.preventDefault();seek(0);}else if(e.code==='End'){e.preventDefault();seek(replay?.frames.length-1||0);}});
$('#save').addEventListener('click',()=>{if(!replay)return;const url=URL.createObjectURL(new Blob([JSON.stringify(replay)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=`brawl-${replay.meta.mapId}-${replay.meta.seed}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
$('#open').addEventListener('click',()=>$('#replayFile').click());
$('#replayFile').addEventListener('change',async()=>{try{const file=$('#replayFile').files[0];if(!file)return;if(file.size>20*1024*1024)throw new Error('回放文件超过 20MB');const r=JSON.parse(await file.text());if(r.meta?.mode!=='brawl')throw new Error('这是双人回放，请到双人场打开。');install(r);$('#error').textContent='';}catch(e){showError(e);}finally{$('#replayFile').value='';}});
function endView(){
 const title=replay.winners.length?replay.winners.map(id=>names[id]).join('、')+(replay.winners.length>1?' 并列获胜':' 获胜'):'无有效胜者';$('#winner').textContent=title;$('#winner').style.color=replay.winners.length===1?COLORS[replay.winners[0]]:'#edf3ff';
 $('#endReason').textContent=`${replay.reason==='survivor'?'生存结算':'60 秒战绩结算'} · ${(replay.frames.length/10).toFixed(1)} 秒`;
 const board=$('#finalStandings');board.replaceChildren();
 for(const r of replay.ranking){const row=document.createElement('div');row.className='standing';const place=document.createElement('span'),name=document.createElement('span'),score=document.createElement('span');place.className='place';place.textContent=String(r.rank);name.textContent=names[r.id];name.style.color=COLORS[r.id];score.textContent=['error','timeout'].includes(r.status)?'运行失败':`${r.points} 分 / ${r.kills} 击毁`;row.append(place,name,score);board.append(row);}
}
function hud(f){
  const ended=!!replay&&idx===replay.frames.length-1,phase=f.arena.phase,z=f.arena.safeZone;
  const alive=Object.values(f.tanks).filter(t=>t.lives>0).length;
  $('#phaseTrail').textContent=`四人混战 · ${alive} 方仍有生命`;
 $('#phase').textContent=ended?'本场结束':{skirmish:'四方争夺',collapse:'危险区正在收紧',finale:'最后决胜'}[phase];
 $('#clock').textContent=ended?(replay.frames.length/10).toFixed(1):((600-(replay?idx+1:0))/10).toFixed(1);$('#clockLabel').textContent=ended?'秒 · 本场用时':'秒倒计时';
 $('#phaseDetail').textContent=ended?'战绩已结算，可以重看交锋过程':f.arena.radarPulse?f.tick>=500&&replay?.meta.engineVersion==='2.6.0'?'终局雷达常亮 · 所有在场坦克持续公开':'雷达正在扫场 · 所有在场坦克短暂公开':z.nextShrinkTick!==null?`${z.min?'危险区每秒扣一格装甲':'三条命，两格装甲'} · ${Math.max(0,(z.nextShrinkTick-f.tick)/10).toFixed(1)} 秒后缩圈`:'最终安全区 · 到时按公开战绩结算';
 for(const id of BRAWL_SIDES){const t=f.tanks[id],s=f.scores[id],card=$(`#card${id}`);card.classList.toggle('out',t.lives===0);card.querySelector('.name span').textContent=replay?names[id].replace(' · ','\n'):'待定席位';card.querySelector('.score strong').textContent=s.points;card.querySelector('.lives').textContent='♥'.repeat(t.lives)+'·'.repeat(3-t.lives);card.querySelectorAll('.armor i').forEach((el,i)=>el.classList.toggle('lost',i>=t.hp));
  card.querySelector('.intent').textContent=['error','timeout'].includes(s.status)?'运行失败':!t.lives?'已出局':!t.onField?`${(t.respawnTicks/10).toFixed(1)}s 后复活`:`${t.rapidTicks?'速射 · ':''}${INTENTS[t.intent]||'意图未申报'}`;
  card.title=`${replay?names[id]:id} · 装甲 ${t.hp}/2 · ${s.kills} 次击毁 · ${s.damage} 点伤害`;
  card.classList.toggle('damaged',t.onField===1&&t.hp===1);
 }
  if(replay){$('#scrub').value=String(idx);$('#scrub').style.setProperty('--played',`${idx/Math.max(1,replay.frames.length-1)*100}%`);$('#timeRead').textContent=`${((idx+1)/10).toFixed(1)} / ${(replay.frames.length/10).toFixed(1)}s`;
  const recent=replay.events.filter(e=>e.kind==='frag'&&e.tick<=idx&&idx-e.tick<=12).at(-1);
  $('#killBanner').hidden=!recent||ended;
  if(recent){$('#killBanner').textContent=`${names[recent.side]} 击毁 ${names[recent.target]}`;$('#killBanner').style.borderColor=COLORS[recent.side];$('#killBanner').title=eventText(recent);}
  let count=0;for(const {e,li}of eventNodes){li.hidden=e.tick>idx;if(!li.hidden)count++;}if(count!==eventCount){$('#events').scrollTop=$('#events').scrollHeight;eventCount=count;}
  const kinds=new Set(['frag','eliminated','repair','rapid','zone','phase','end','error','timeout']);let latest=null;for(const e of replay.events){if(e.tick>idx)break;if(kinds.has(e.kind)&&idx-e.tick<50)latest=e;}
  $('#callout').textContent=latest?eventText(latest):f.arena.supply?.available?'补给仍在场上。坦克靠近时，留意另外两侧的射线。':'暂无新的击毁或补给事件，观察转位与安全区边界。';
  if(ended)endView();
 }
}
function loop(now){
  const dt=Math.min(.25,Math.max(0,(now-lastTime)/1000));lastTime=now;
  const before=idx;
 if(playing&&replay&&!job){fraction+=dt*10*Number($('#speed').value);while(fraction>=1){fraction--;if(idx<replay.frames.length-1)idx++;else{playing=false;fraction=0;syncPlay();break;}}}
  const f=replay?replay.frames[idx]:preview;
  if(playing&&idx!==before)audio.play(fxByTick.get(idx)||[]);
 if(idx!==lastHud){hud(f);lastHud=idx;}
 const fx=[];for(let tick=idx-6;tick<=idx;tick++)fx.push(...(fxByTick.get(tick)||[]));renderer.draw(f,replay?.frames[idx+1],playing?fraction:0,fx);
 $('#end').hidden=!!job||!replay||idx!==replay.frames.length-1||playing||closedEnd;
 requestAnimationFrame(loop);
}
document.addEventListener('visibilitychange',()=>{if(document.hidden){playing=false;syncPlay();}lastTime=performance.now();});
window.addEventListener('pagehide',()=>job?.abort());
syncConfig();requestAnimationFrame(loop);
const sharedReplay=new URL(location.href).searchParams.get('replay');
if(sharedReplay){
 if(!/^[a-z0-9]+(?:[-.][a-z0-9]+)*\.json$/.test(sharedReplay))showError(new Error('回放文件名不合法'));
 else fetch(`./replays/${sharedReplay}`).then(r=>{
  if(!r.ok)throw new Error('回放文件未找到');
  return r.json();
 }).then(r=>{install(r);$('#error').textContent='';}).catch(showError);
}
