const tanks = require('../../games/tanks/match.cjs');
const roster = tanks.loadTankRoster();
const byId = new Map(roster.map(b=>[b.id,b]));
const ids=['harrier','tank26','vector','viper-longcat'];
(async()=>{
  for(let i=0;i<3;i++){
    const seats=ids.map(id=>({id,name:byId.get(id).name,code:byId.get(id).code}));
    const m=await tanks.playBrawl({seats, seed:500+i, mapId:'crossroads'});
    console.log(`${m.elapsedMs}ms ${m.ticks}拍 ${m.msPerTick}ms/拍 faults=${JSON.stringify(m.faults)}`);
  }
})();
