const tanks = require('../../games/tanks/match.cjs');
const sets = [
  ['harrier','tank26','vector','viper-longcat'],
  ['astra-knife','ghostline-haiku','parallax-opus','kestrel-kimi'],
  ['apex-warden-spark','sidecut-grok','polaris-gemini38','redline-minimax31'],
  ['shrike-deepseek','shrike26-glm','ocelot-mimo','raptor-openpangu'],
  ['iron-ambush-luna56','rift-harvest-sol56','parallax-astra','kestrel-fable'],
  ['peregrine-step5','vortex-minimax','tank26','harrier'],
];
const roster = tanks.loadTankRoster();
const byId = new Map(roster.map(b=>[b.id,b]));
(async()=>{
  let i=0;
  for(const ids of sets){
    const seats = ids.map(id=>({id, name:byId.get(id).name, code:byId.get(id).code}));
    const m = await tanks.playBrawl({seats, seed:2+i, mapId:'crossroads', rotation:i});
    const w = [...m.seats].sort((a,b)=>a.rank-b.rank)[0];
    console.log(`${String(m.elapsedMs).padStart(5)} ms · ${String(m.ticks).padStart(3)} tick · win ${w.name.padEnd(20)} · faults ${JSON.stringify(m.faults)} · ${m.stopReason}`);
    i++;
  }
})();
