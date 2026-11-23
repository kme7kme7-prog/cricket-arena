const adapter = require('../../games/tanks/adapter.cjs');
const tanks = require('../../games/tanks/match.cjs');
const {performance} = require('node:perf_hooks');
(async()=>{
  const E = await adapter.engine();
  const roster = tanks.loadTankRoster();
  const byId = new Map(roster.map(b=>[b.id,b]));
  const apis = ['harrier','tank26','vector','viper-longcat'].map(id => adapter.load(byId.get(id).code));

  const s = E.createBrawl('crossroads', 77);
  let tView=0, tDecide=0, tStep=0, tSnap=0, ticks=0;
  for (let tick=0; tick<600; tick++) {
    let t0 = performance.now();
    const views = apis.map((_,i) => adapter.observationFrom(E, s, ['A','B','C','D'][i]));
    tView += performance.now()-t0;

    t0 = performance.now();
    const acts = {};
    for (let i=0;i<4;i++) acts[['A','B','C','D'][i]] = adapter.action(apis[i].decide(structuredClone(views[i]))).action;
    tDecide += performance.now()-t0;

    t0 = performance.now();
    const r = E.stepBrawl(s, acts);
    tStep += performance.now()-t0;

    t0 = performance.now();
    E.snapshotBrawl(s);
    tSnap += performance.now()-t0;

    ticks++;
    if (r.end) break;
    s.tick++;
  }
  const total = tView+tDecide+tStep+tSnap;
  console.log(`ticks ${ticks}`);
  console.log(`view build : ${tView.toFixed(0)} ms (${(tView/ticks).toFixed(2)}/tick)`);
  console.log(`clone+decide: ${tDecide.toFixed(0)} ms (${(tDecide/ticks).toFixed(2)}/tick)`);
  console.log(`stepBrawl  : ${tStep.toFixed(0)} ms (${(tStep/ticks).toFixed(2)}/tick)`);
  console.log(`snapshot   : ${tSnap.toFixed(0)} ms (${(tSnap/ticks).toFixed(2)}/tick)`);
  console.log(`TOTAL      : ${total.toFixed(0)} ms  -> ${(total/ticks).toFixed(2)} ms/tick`);
})();
