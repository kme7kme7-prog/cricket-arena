// Engine checks only. Current bot.js is exercised by the separate preflight command.
import assert from 'node:assert/strict';
import E from './engine/core.js';
import {ranks,modernSource} from './shared.mjs';
import {BUDGET} from './budget.mjs';
import {arrangements,entrant,seatSeeds,runtime} from './match.mjs';
import {BotSlot} from './engine/runtime.js';

function board(turn=0,cap=60){
  const s=E.createGame({n:4,size:8,seed:11,maxTurns:cap});
  s.owner.fill(-1);s.army.fill(0);s.isCity.fill(0);s.isGeneral.fill(0);s.time=turn;
  return s;
}
function put(s,r,c,p,army,kind){
  const i=r*8+c;s.owner[i]=p;s.army[i]=army;
  s.isGeneral[i]=Number(kind==='general');s.isCity[i]=Number(kind==='city');return i;
}
const go=(r,c,d)=>[r,c,d,false];
const pair=[go(3,2,3),go(3,4,2),null,null];
function contest(){
  const s=board(), target=3*8+3;
  put(s,3,2,0,10);put(s,3,4,1,10);put(s,4,2,-1,0);
  return {s,target};
}
const base=contest();
const order=E.moveOrder(base.s,pair);E.tick(base.s,pair);
assert.equal(base.s.owner[base.target],0);assert.equal(base.s.army[base.target],0);
for(const setup of [
  s=>go(4,2,0), // published neutral source
  s=>{put(s,4,2,2,1);return go(4,2,0);},
  s=>{put(s,0,2,2,9);return go(0,2,0);},
  s=>{put(s,4,2,2,9);put(s,5,2,-2,0);return go(4,2,1);},
  s=>{put(s,4,2,2,9);s.eliminated[2]=true;return go(4,2,0);},
  s=>go(-1,2,0),
]){
  const {s}=contest();
  const bad=setup(s),control=structuredClone(s);
  const actions=[...pair];actions[2]=bad;
  assert.deepEqual(E.moveOrder(s,actions),order);
  E.tick(control,pair);E.tick(s,actions);
  assert.deepEqual(E.snapshot(s),E.snapshot(control));
}
console.log('PASS F-01 public neutral fake; one army, edge, mountain, eliminated and malformed; exact frame equality');

const hidden=board();
put(hidden,0,0,0,1,'general');const victim=put(hidden,7,7,1,1,'general');
put(hidden,7,6,2,10);put(hidden,0,7,3,3,'general');
const mountain=put(hidden,6,5,-2,0),city=put(hidden,6,4,-1,45,'city');
hidden.initialTerrain=E.terrainMeta(hidden);
const before=E.viewFor(hidden,0);
assert.equal(before.structures_in_fog[mountain],true);
assert.equal(before.structures_in_fog[city],true);
E.tick(hidden,[null,null,go(7,6,3),null]);
assert.deepEqual(E.viewFor(hidden,0),{...before,turn:1});
assert.equal(E.viewFor(hidden,2).castles[victim],true);
assert.equal(E.viewFor(hidden,2).owners[victim],2);
const witness=put(hidden,6,7,0,1);
assert.equal(E.viewFor(hidden,0).castles[victim],true);
hidden.owner[witness]=-1;
hidden.owner[city]=2;hidden.army[city]=91;
assert.deepEqual(E.viewFor(hidden,0),{...before,turn:1});

async function observed(code,wanted){
  const slot=new BotSlot({id:'fog',name:'fog',code},21,BUDGET.actMs);
  try{await slot.ready();assert.equal(await slot.ask(E.viewFor(hidden,0)),wanted);assert.equal(slot.faults,0);}
  finally{slot.dispose();}
}
await observed('function act(o){if(!o.fog[63]||o.structures_in_fog[63]||o.enemy_army)throw Error("fog");return null}',null);
await observed(modernSource('module.exports={act(o){if(!o.fog_cells[7][7]||o.structures_in_fog[7][7]||o.opponent_army_count)throw Error("fog");return [1,0,0,0,0]}}'),null);
console.log('PASS F-02 remote capture and city transfer invisible; visible city then static fog; both ABIs');

const four=[go(2,3,1),go(4,3,0),go(3,2,3),go(3,4,2)];
const equal=board();
four.forEach(([r,c],i)=>put(equal,r,c,i,9));
const orders=Array.from({length:8},(_,t)=>{equal.time=t;return E.moveOrder(equal,four)});
for(let a=0;a<4;a++){
  for(let slot=0;slot<4;slot++)assert.equal(orders.filter(o=>o[slot]===a).length,2);
  for(let b=a+1;b<4;b++)assert.equal(orders.filter(o=>o.indexOf(a)<o.indexOf(b)).length,4);
}
for(const count of [2,3,4]){
  const s=structuredClone(equal);s.time=0;E.tick(s,four.map((a,i)=>i<count?a:null));
  assert.equal(s.owner[27],count>=3?2:0);
}
const chase=board();
put(chase,2,2,0,6);put(chase,2,3,1,9);
assert.deepEqual(E.moveOrder(chase,[go(2,2,3),go(2,3,3),null,null]).slice(0,2),[0,1]);
const cycle=board();
[[2,2],[2,3],[3,3],[3,2]].forEach(([r,c],i)=>put(cycle,r,c,i,8));
assert.deepEqual(E.moveOrder(cycle,[go(2,2,3),go(2,3,1),go(3,3,2),go(3,2,0)]),[0,1,2,3]);

const mutual=board();
put(mutual,1,1,0,12,'general');put(mutual,1,2,1,6,'general');
E.tick(mutual,[go(1,1,3),go(1,2,2),null,null]);
assert.deepEqual(mutual.eliminated,[false,true,false,false]);assert.equal(mutual.army[10],5);
const chain=board(0,1);
put(chain,2,2,0,20);put(chain,2,3,1,2,'general');put(chain,5,5,0,2,'general');
const inherited=put(chain,2,4,1,9);
put(chain,5,4,2,10);put(chain,7,7,3,1,'general');
E.tick(chain,[go(2,2,3),null,go(5,4,3),null]);
assert.deepEqual(chain.events.map(e=>[e.by,e.target,e.t]),[[0,1,1],[2,0,1]]);
assert.equal(chain.owner[inherited],2);assert.equal(chain.army[inherited],3);
assert.deepEqual(ranks({meta:{n:4,reason:chain.reason},frames:[E.snapshot(chain)]}),[3,3,1,1]);
assert.equal(ranks({meta:{n:4,reason:'all-forfeit'},frames:[]}),null);
const income=board(49,50);
const gen=put(income,2,2,0,3,'general'),land=put(income,3,3,0,2),c=put(income,4,4,1,6,'city');
E.tick(income,Array(4).fill(null));assert.deepEqual([income.army[gen],income.army[land],income.army[c]],[5,3,8]);
assert.equal(income.reason,'turn-limit');
console.log('PASS chase, cycle, mutual, equal strength, 2/3/4 contested, inheritance, ranking, growth, eight-turn priority');

const ids=['a','b','c','d'];
const all=arrangements(ids,'all');
assert.equal(new Set(all.map(x=>x.join())).size,24);
const streams=new Map();
for(const player of ids)for(let seat=0;seat<4;seat++)assert.equal(all.filter(x=>x[seat]===player).length,6);
for(const seats of all){
  const r=seatSeeds(Buffer.alloc(32,42),{seats,map:{requested:11}});
  seats.forEach((id,i)=>{if(streams.has(id))assert.equal(r[i],streams.get(id));else streams.set(id,r[i]);});
}
const meta={id:'source',name:'source',api:'modern'}, source='module.exports={act(){return [1,0,0,0,0]}}';
const pad=size=>Buffer.from(source.padEnd(size));
assert.equal(entrant(meta,pad(65536)).sha256.length,64);
assert.throws(()=>entrant(meta,pad(65537)),/65,536/);
assert.throws(()=>entrant(meta,Buffer.from([0xff])));
console.log('PASS source UTF-8 65536/65537, 24 positions × six and stable RNG by entrant',JSON.stringify(runtime()));
