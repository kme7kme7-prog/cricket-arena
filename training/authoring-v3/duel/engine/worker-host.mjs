import {Worker} from 'node:worker_threads';
export class WorkerSlot{
 constructor(workerFile,data,timeout){
  this.worker=new Worker(workerFile,{workerData:data,execArgv:[],resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:32}});
  this.timeout=timeout;this.id=0;
 }
 ready(){
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.stop();reject(new Error('启动超时 2 秒'));},2000);
   const listener=value=>{clearTimeout(timer);this.worker.off('message',listener);if(value.ready)resolve();else reject(new Error(value.error||'子进程异常退出'));};
   this.worker.once('message',listener);this.worker.once('error',error=>{clearTimeout(timer);reject(error);});
  });
 }
 act(payload){
  const id=++this.id;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.stop();reject(new Error('执行超时'));},this.timeout);
   const listener=value=>{if(value.id!==id)return;clearTimeout(timer);this.worker.off('message',listener);if(value.error)reject(new Error(value.error));else resolve(value);};
   this.worker.once('message',listener);this.worker.postMessage({...payload,id});
  });
 }
 stop(){return this.worker.terminate();}
}
