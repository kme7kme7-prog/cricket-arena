import {createBrawl, buildBrawlPlayerState, stepBrawl} from '../../games/tanks/engine/core/brawl.js';
import {performance} from 'node:perf_hooks';
import fs from 'node:fs';
import vm from 'node:vm';
const SIDES=['A','B','C','D'];
function loadVm(code){
  const sandbox={Math,JSON,Date,Array,Object,String,Number,Boolean,Map,Set,Uint8Array,Int8Array,Int16Array,Int32Array,Float32Array,Float64Array};
  vm.createContext(sandbox); vm.runInContext(code,sandbox); return sandbox.decide;
}
function loadFn(code){
  const ILLEGAL=['require','process','globalThis','global','Buffer','module','fetch','setTimeout','setInterval','setImmediate','clearTimeout','clearInterval'];
  const body=['"use strict";','var module={exports:{}};','var exports=module.exports;',code,'\n;return {decide: typeof decide==="function"?decide:(module.exports&&module.exports.decide)||null, reset: typeof reset==="function"?reset:null};'].join('\n');
  return new Function(...ILLEGAL, body)(...ILLEGAL.map(()=>undefined)).decide;
}
// equivalence: do both loaders produce the same decisions on the same states?
const s=createBrawl('crossroads',2);
const states=[];
for(let t=0;t<200;t++){ states.push(buildBrawlPlayerState(s,'A')); s.tick++; }
let same=0, diff=0;
for(const bot of ['tank26','harrier','vector','viper-longcat','astra-knife','ghostline-haiku']){
  const code=fs.readFileSync(`../../games/tanks/bots/${bot}.js`,'utf8');
  const a=loadVm(code), b=loadFn(code);
  for(const st of states){
    const ra=JSON.stringify(a(structuredClone(st)));
    const rb=JSON.stringify(b(structuredClone(st)));
    if(ra===rb) same++; else diff++;
  }
}
console.log(`decision parity: same ${same} · diff ${diff}`);
