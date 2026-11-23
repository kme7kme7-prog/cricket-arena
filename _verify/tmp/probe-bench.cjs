const tanks = require('../../games/tanks/match.cjs');
const roster = tanks.loadTankRoster();
const byId = new Map(roster.map(b=>[b.id,b]));
const sets = [
  ['harrier','tank26','vector','viper-longcat'],
  ['astra-knife','ghostline-haiku','parallax-opus','kestrel-kimi'],
  ['apex-warden-spark','sidecut-grok','polaris-gemini38','redline-minimax31'],
];
(async()=>{
  const times=[]; const ticks=[]; let faults=0;
  for(let rep=0; rep<3; rep++){
    for(let i=0;i<sets.length;i++){
      const seats = sets[i].map(id=>({id, name:byId.get(id).name, code:byId.get(id).code}));
      const m = await tanks.playBrawl({seats, seed:40+rep*3+i, mapId:'crossroads'});
      times.push(m.elapsedMs); ticks.push(m.ticks); faults += m.faults.reduce((a,b)=>a+b,0);
      process.stdout.write(`${m.elapsedMs}ms/${m.ticks}t `);
    }
  }
  times.sort((a,b)=>a-b);
  console.log('\nruns', times.length, '| min', times[0], '| median', times[Math.floor(times.length/2)], '| max', times.at(-1), '| total faults', faults);
  console.log('ticks min', Math.min(...ticks), 'max', Math.max(...ticks));
})();
