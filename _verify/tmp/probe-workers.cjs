// Measure what a worker round-trip costs vs bot compute, inside the real path.
const {Worker} = require('node:worker_threads');
const {performance} = require('node:perf_hooks');
const path = require('node:path');
const fs = require('node:fs');
const adapter = require('../../games/tanks/adapter.cjs');

const src = `
(() => {
const {parentPort, workerData} = require('node:worker_threads');
const adapter = require(workerData.adapterPath);
const api = adapter.load(workerData.code, {compileMs: 2000});
parentPort.on('message', (view) => {
  parentPort.postMessage({ok: true, action: api.decide(view)});
});
parentPort.postMessage({ok: true, ready: true});
})();
`;

const code = fs.readFileSync(path.join(__dirname,'../../games/tanks/bots/tank26.js'),'utf8');

(async () => {
  const E = await adapter.engine();
  const s = E.createBrawl('crossroads', 5);
  for (let i=0;i<150;i++) s.tick++;
  const view = adapter.observationFrom(E, s, 'A');

  const w = new Worker(src, {eval:true, workerData:{code, adapterPath: path.join(__dirname,'../../games/tanks/adapter.cjs')}, resourceLimits:{maxOldGenerationSizeMb:200}});
  await new Promise(r => w.once('message', r));

  const ask = (v) => new Promise(res => {
    const t = setTimeout(()=>res({timeout:true}), 2000);
    w.once('message', (m) => { clearTimeout(t); res(m); });
    const t0 = performance.now();
    w.postMessage(v);
    // measure locally by wrapping resolution
  });

  // warmup
  for (let i=0;i<40;i++) await ask(view);
  const N = 200;
  const t0 = performance.now();
  for (let i=0;i<N;i++) await ask(view);
  const per = (performance.now()-t0)/N;
  console.log(`worker round-trip + decide: ${per.toFixed(3)} ms each (${N} samples)`);

  // structured clone cost alone
  const t1 = performance.now();
  for (let i=0;i<N;i++) { structuredClone(view); }
  console.log(`structuredClone(view): ${((performance.now()-t1)/N).toFixed(3)} ms each`);

  // in-process decide for comparison
  const api = adapter.load(code);
  for (let i=0;i<40;i++) api.decide(structuredClone(view));
  const t2 = performance.now();
  for (let i=0;i<N;i++) api.decide(structuredClone(view));
  console.log(`in-process decide (pre-cloned): ${((performance.now()-t2)/N).toFixed(3)} ms each`);

  console.log(`view bytes: ~${JSON.stringify(view).length}`);
  w.terminate();
})();
