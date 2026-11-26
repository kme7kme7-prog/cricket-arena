import http from 'node:http';
import {readFile,stat,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {spawn} from 'node:child_process';

const root=await realpath(fileURLToPath(new URL('.',import.meta.url)));
const port=process.env.PORT===undefined?0:Number(process.env.PORT);
if(!Number.isInteger(port)||port<0||port>65535)throw new Error('PORT 必须是 0–65535 的整数；0 为自动选择');
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.md':'text/plain; charset=utf-8'};
const server=http.createServer(async(req,res)=>{
 try{
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end();return;}
  const requested=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(requested.includes('\\')||requested.includes('\0')){res.writeHead(403);res.end();return;}
  const file=path.resolve(root,requested==='/'?'brawl.html':requested.slice(1));
  const actual=await realpath(file),rel=path.relative(root,actual);
  if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)){res.writeHead(403);res.end();return;}
  if(!(await stat(actual)).isFile()){res.writeHead(404);res.end();return;}
  const body=await readFile(actual);
  res.writeHead(200,{'Content-Type':types[path.extname(actual)]||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
   'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-eval' blob:; worker-src blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'"});
  res.end(req.method==='HEAD'?undefined:body);
 }catch{res.writeHead(404);res.end('Not found');}
});
server.on('error',error=>{console.error(error.message);process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>{
 const url=`http://127.0.0.1:${server.address().port}/brawl.html`;
 console.log(`参赛工作区观战：${url}\n仅提供本工作区 engine 文件。按 Ctrl+C 停止。`);
 if(process.argv.includes('--open')){
  const [command,args]=process.platform==='win32'?['cmd.exe',['/d','/c','start','',url]]:process.platform==='darwin'?['open',[url]]:['xdg-open',[url]];
  spawn(command,args,{windowsHide:true,stdio:'ignore'}).on('error',()=>{});
 }
});
