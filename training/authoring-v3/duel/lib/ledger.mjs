import {existsSync,readFileSync,readdirSync,mkdirSync,writeFileSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {sha256,fileSha} from '../common/lib/paths.mjs';
export function loadLedger(entryDir){const file=join(entryDir,'iteration-log.jsonl');if(!existsSync(file))return [];
 return readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse);}
export function appendLedger(entryDir,row){mkdirSync(entryDir,{recursive:true});appendFileSync(join(entryDir,'iteration-log.jsonl'),JSON.stringify(row)+'\n');}
export function saveCandidate(entryDir,source){
 const digest=sha256(source),directory=join(entryDir,'candidates',digest),file=join(directory,'bot.js');
 mkdirSync(directory,{recursive:true});
 if(existsSync(file)){if(fileSha(file)!==digest)throw new Error('??????? SHA ??');return {sha256:digest,file,new:false};}
 writeFileSync(file,source,{flag:'wx'});return {sha256:digest,file,new:true};
}
export function currentSource(entryDir){const file=join(entryDir,'bot.js');if(!existsSync(file))throw new Error('???? bot.js');return {source:readFileSync(file),sha256:fileSha(file)};}
export function requireFrozen(entryDir,digest){if(!/^[a-f0-9]{64}$/.test(digest))throw new Error('?? SHA ???');const file=join(entryDir,'freezes',digest+'.json');if(!existsSync(file))throw new Error('???????'+digest);return JSON.parse(readFileSync(file,'utf8'));}
export function freeze(entryDir,digest,meta){if(!/^[a-f0-9]{64}$/.test(digest))throw new Error('???? SHA ???');const file=join(entryDir,'freezes',digest+'.json');mkdirSync(join(entryDir,'freezes'),{recursive:true});if(existsSync(file))return JSON.parse(readFileSync(file,'utf8'));writeFileSync(file,JSON.stringify(meta,null,2)+'\n',{flag:'wx'});return meta;}

export function sourceDigest(file){return fileSha(file);}
