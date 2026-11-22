import {readFileSync,writeFileSync} from 'node:fs';
import {basename} from 'node:path';
const table=(()=>{const out=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;out[n]=c>>>0;}return out;})();
function crc32(data){let c=0xffffffff;for(const byte of data)c=table[(c^byte)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
function safeName(name){if(!name||name.includes('\\')||name.startsWith('/')||name.split('/').some(p=>!p||p==='.'||p==='..'))throw new Error('ZIP ????????'+name);return name;}
export function writeStoredZip(file,files){
 const local=[] ,central=[];let offset=0;
 for(const [name,data] of Object.entries(files).sort()){
  const nameBytes=Buffer.from(safeName(name),'utf8'),bytes=Buffer.isBuffer(data)?data:Buffer.from(data),checksum=crc32(bytes);
  const header=Buffer.alloc(30);header.writeUInt32LE(0x04034b50,0);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt16LE(0,8);
  header.writeUInt16LE(0,10);header.writeUInt16LE(0,12);header.writeUInt32LE(checksum,14);header.writeUInt32LE(bytes.length,18);header.writeUInt32LE(bytes.length,22);header.writeUInt16LE(nameBytes.length,26);header.writeUInt16LE(0,28);
  local.push(header,nameBytes,bytes);offset+=30+nameBytes.length+bytes.length;
 }
 let centralSize=0;offset=0;
 for(const [name,data] of Object.entries(files).sort()){
  const nameBytes=Buffer.from(safeName(name),'utf8'),bytes=Buffer.isBuffer(data)?data:Buffer.from(data),checksum=crc32(bytes);
  const entry=Buffer.alloc(46);entry.writeUInt32LE(0x02014b50,0);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(0x800,8);entry.writeUInt16LE(0,10);entry.writeUInt16LE(0,12);entry.writeUInt16LE(0,14);entry.writeUInt32LE(checksum,16);entry.writeUInt32LE(bytes.length,20);entry.writeUInt32LE(bytes.length,24);entry.writeUInt16LE(nameBytes.length,28);entry.writeUInt32LE(offset,42);
  central.push(entry,nameBytes);centralSize+=46+nameBytes.length;offset+=30+nameBytes.length+bytes.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(central.length,8);end.writeUInt16LE(central.length,10);end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);
 writeFileSync(file,Buffer.concat([...local,...central,end]),{flag:'wx'});
}
export function readStoredZip(file){
 const data=readFileSync(file);if(data.readUInt32LE(0)!==0x04034b50)throw new Error('?????? ZIP');let offset=0;const files={};
 while(offset<data.length&&data.readUInt32LE(offset)===0x04034b50){
  if(offset+30>data.length)throw new Error('ZIP ?????');
  const method=data.readUInt16LE(offset+8);if(method!==0)throw new Error('?? ZIP ??? store ??');
  const size=data.readUInt32LE(offset+18),nameLength=data.readUInt16LE(offset+26),extra=data.readUInt16LE(offset+28);
  if(offset+30+nameLength+extra+size>data.length)throw new Error('ZIP ????');
  const name=data.subarray(offset+30,offset+30+nameLength).toString('utf8');safeName(name);
  if(Object.hasOwn(files,name))throw new Error('ZIP ?????'+name);
  files[name]=data.subarray(offset+30+nameLength+extra,offset+30+nameLength+extra+size);offset+=30+nameLength+extra+size;
 }
 return files;
}
