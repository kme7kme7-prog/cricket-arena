// Verify the 2 s hard timeout really kills a hanging bot, and that the match
// still finishes with the other three seats playing.
const tanks = require('../../games/tanks/match.cjs');
const roster = tanks.loadTankRoster();
const byId = new Map(roster.map(b=>[b.id,b]));

const hung = `
function decide(){ for(;;){} }   // never returns
`;
const crash = `
function decide(){ throw new Error('deliberate crash'); }
`;
(async()=>{
  const seats = [
    {id:'hang', name:'HANG', code: hung},
    {id:'crash', name:'CRASH', code: crash},
    {id:'vector', name:byId.get('vector').name, code:byId.get('vector').code},
    {id:'tank26', name:byId.get('tank26').name, code:byId.get('tank26').code},
  ];
  const t0 = Date.now();
  const m = await tanks.playBrawl({seats, seed:9, mapId:'crossroads'});
  console.log(`finished in ${Date.now()-t0} ms (elapsedMs ${m.elapsedMs}), ticks ${m.ticks}`);
  console.log('faults', JSON.stringify(m.faults));
  for (const s of m.seats) console.log(' ', s.side, s.name.padEnd(10), 'status', s.status, 'faults', s.faults, 'err', s.lastError);
  console.log('winner:', m.winner);
})();
