import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {sha256} from '../common/lib/paths.mjs';
export const tag=()=>new Date().toISOString().replace(/[:.]/g,'-')+'-'+process.pid;
export function reportKey(stage,sourceDigest,config,extra=''){return sha256(JSON.stringify({stage,sourceDigest,config,extra}));}
export function existing(directory,key){
 for(const name of existsSync(directory)?readdirSync(directory):[]){const file=join(directory,name,'report.json');if(existsSync(file)){const report=JSON.parse(readFileSync(file,'utf8'));if(report.key===key)return {directory:join(directory,name),report};}}
 return null;
}
export function createBatch(directory){mkdirSync(directory,{recursive:true});const name=tag(),dir=join(directory,name);mkdirSync(dir);return {dir,name};}
export function append(entry,data){const file=join(entry,'iteration-log.jsonl');writeFileSync(file,JSON.stringify(data)+'\n',{flag:'a'});}
export function listReports(entry,stage){const base=join(entry,'evaluations',stage);if(!existsSync(base))return [];
 return readdirSync(base).sort().flatMap(name=>{const file=join(base,name,'report.json');return existsSync(file)?[{directory:join(base,name),report:JSON.parse(readFileSync(file,'utf8'))}]:[];});}
export const randomHex=bytes=>randomBytes(bytes).toString('hex');
