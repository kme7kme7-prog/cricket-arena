const tanks = require('../../games/tanks/match.cjs');
const roster = tanks.loadTankRoster();
const byId = new Map(roster.map(b=>[b.id,b]));
const ids = ['harrier','tank26','vector','viper-longcat'];
const seats = ids.map(id=>({id, name:byId.get(id).name, code:byId.get(id).code}));
(async()=>{
  // 1) real bots, full match
  const m = await tanks.playBrawl({seats, seed:77, mapId:'crossroads'});
  console.log(`real bots : ${m.elapsedMs} ms / ${m.ticks} ticks = ${m.msPerTick} ms/tick, faults ${JSON.stringify(m.faults)}`);

  // 2) same seats but a trivial bot, to isolate engine + IPC overhead
  const trivial = ids.map((id,i)=>({id:id+'-t', name:'stay-'+i, code:'function decide(){return {move:"stay",fire:false};}'}));
  const m2 = await tanks.playBrawl({seats: trivial, seed:77, mapId:'crossroads'});
  console.log(`trivial   : ${m2.elapsedMs} ms / ${m2.ticks} ticks = ${m2.msPerTick} ms/tick`);
})();
