import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {Script} from 'node:vm';
export const hash=value=>createHash('sha256').update(value).digest('hex');
export function load(file){
 const bytes=readFileSync(file);if(!bytes.length||bytes.length>65536)throw new Error('bot.js ??? 1?65,536 ??');
 const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 new Script(source,{filename:'bot.js'});
 return {bytes,source,sha256:hash(bytes)};
}
export function behaviour(source){
 const block=/async|await|Promise|queueMicrotask|\bimport\s*\(/g;
 const found=String(source).match(block);
 return found?['static-unsupported:'+[...new Set(found)].join(','),[]]:[];
}
