'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const Module=require('node:module'),fs=require('node:fs'),path=require('node:path');
let bot,randomState=workerData.seed>>>0;
Math.random=()=>{randomState=(randomState+0x6d2b79f5)|0;let x=Math.imul(randomState^(randomState>>>15),1|randomState);x^=x+Math.imul(x^(x>>>7),61|x);return((x^(x>>>14))>>>0)/4294967296;};
try {
 bot=new Module(workerData.sourceFile);
 bot.filename=workerData.sourceFile;
 bot.paths=Module._nodeModulePaths(path.dirname(workerData.sourceFile));
 bot._compile(fs.readFileSync(workerData.sourceFile,'utf8'),workerData.sourceFile);
 if(typeof bot.exports.act!=='function')throw new Error('opponent must export act(view)');
 parentPort.postMessage({ready:true});
 parentPort.on('message',({id,view})=>{
  let action;
  try { action=bot.exports.act(view); if(action&&typeof action.then==='function')throw new Error('opponent action must be synchronous'); }
  catch(error){ parentPort.postMessage({id,error:String(error&&error.message||error).slice(0,500)}); return; }
  if(action===null||action===undefined){parentPort.postMessage({id,action:null});return;}
  if(Array.isArray(action)&&action.length===4){action=[action[0],action[1],action[2],action[3]?1:0];}
  if(!Array.isArray(action)||action.length!==4||!action.slice(0,3).every(Number.isInteger)){parentPort.postMessage({id,error:'opponent action must be four integers'});return;}
  parentPort.postMessage({id,action});
 });
} catch(error){parentPort.postMessage({ready:false,error:String(error&&error.message||error)});}

