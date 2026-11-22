'use strict';
const {parentPort,workerData} = require('node:worker_threads');
const vm = require('node:vm');
const {load, observation, terminal, release} = require('./bulk_backend.cjs');
const loading = process.hrtime.bigint();
const core = load(workerData.mode, workerData.backend);
const coreLoadMs = Number(process.hrtime.bigint() - loading) / 1e6;
const scripts=workerData.sources.map(s=>new vm.Script(s));
parentPort.postMessage({ready:true,core_load_ms:coreLoadMs});
function fresh(script) {
  const context=vm.createContext({module:{exports:{}},process:{env:{}},console:{error(){},log(){}}});
  script.runInContext(context); const bot=context.module.exports;
  if(typeof bot.act!=='function') throw Error('missing act');
  if(typeof bot.reset==='function') bot.reset();
  return bot;
}
function valid(a, h, w) {
 return Array.isArray(a)&&a.length===5&&a.every(Number.isInteger)&&[0,1].includes(a[0])&&a[1]>=0&&a[1]<h&&a[2]>=0&&a[2]<w&&a[3]>=0&&a[3]<4&&[0,1].includes(a[4]);
}
parentPort.on('message', job=>{
 const started=process.hrtime.bigint();
 try {
  const bots=scripts.map(fresh); if(job.side) bots.reverse();
  const state=core.createGame(job.grid);
  let result;
  try {
   const actions=[];
   while(state.winner<0 && state.turn<600) {
    const acts=bots.map((b,i)=>b.act(observation(core,state,i)));
    if(acts.some(a=>!valid(a,state.H,state.W))) throw Error('invalid or asynchronous action');
    actions.push(acts); core.step(state,acts);
   }
   result={id:job.id,seed:job.seed,side:job.side,mode:workerData.mode,turns:state.turn,winner:state.winner,
     reason:state.winner<0?'truncation':'capture',faults:0,terminal_sha256:terminal(state),actions};
  } finally {
   release(core,state);
  }
  parentPort.postMessage({...result,compute_ms:Number(process.hrtime.bigint()-started)/1e6});
 } catch(e) {parentPort.postMessage({id:job.id,seed:job.seed,side:job.side,error:String(e.stack||e),faults:1});}
});
