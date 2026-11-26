import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readdirSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {join,dirname,relative,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {checkWorkspace,trainingRoster,root,safePath} from '../tools/paths.mjs';
import {evaluate} from '../tools/evaluate.mjs';
import {runBrawl,createBrawl,buildBrawlPlayerState,stepBrawl,brawlZone,insideBrawlZone} from '../engine/src/core/brawl.js';
import {loadBrawlMap,freeBrawlCell} from '../engine/src/core/brawl-maps.js';
import {createStrictLocalAdapter} from '../engine/src/runner/strict-adapter.js';
import {createLocalAdapter} from '../engine/src/runner/match-runner.js';
import {validateBrawlReplay} from '../engine/src/runner/brawl-replay.js';

const passive='function decide(){return {move:"stay",fire:false,intent:"hold"};}';
function cleanTestDirectory(dir){
 for(const item of readdirSync(dir,{withFileTypes:true})){
  const path=join(dir,item.name);if(item.isDirectory()&&!item.isSymbolicLink())cleanTestDirectory(path);else unlinkSync(path);
 }
 rmdirSync(dir);
}
function author(t,source=passive){
 const name='test-author-'+randomUUID().replaceAll('-','').slice(0,10),dir=safePath(`entries/${name}`);
 mkdirSync(dir);writeFileSync(join(dir,'bot.js'),source);
 t.after(()=>{assert.equal(dirname(dir),join(root,'entries'));if(existsSync(dir))cleanTestDirectory(dir);});
 return {dir,bot:relative(root,join(dir,'bot.js')),out:relative(root,join(dir,'evaluation'))};
}

test('固定材料完整，名单只含七名允许对手',()=>{
 const manifest=checkWorkspace(),policy=trainingRoster();assert.ok(manifest.files.length>20);
 assert.deepEqual(policy.allowedOpponents.map(row=>row.id).sort(),['baseline-04','baseline-01','practice-guard','practice-patrol','practice-rookie','baseline-03','baseline-02'].sort());
 assert.equal(policy.defaultDeny,true);assert.ok(!manifest.files.some(row=>row.path.includes('harrier')||row.path.includes('backups/')));
});

test('三张地图在每次缩圈后保持 2×2 可通，支持四个角落',()=>{
 for(const id of ['crossroads','islands','ruins']){
  const map=loadBrawlMap(id);
  for(let y=0;y<26;y++)for(let x=0;x<26;x++)assert.equal(map[y][x],map[x][25-y]);
  for(const tick of [0,200,250,300,350,400,450,500,550]){
   const zone=brawlZone(tick),free=new Set();for(let y=zone.min;y<zone.max;y++)for(let x=zone.min;x<zone.max;x++)if(freeBrawlCell(map,x,y))free.add(y*25+x);
   const q=[312],seen=new Set(q);assert.ok(free.has(312));
   for(let i=0;i<q.length;i++){const x=q[i]%25,y=Math.floor(q[i]/25);for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){const nx=x+dx,ny=y+dy,k=ny*25+nx;if(nx>=zone.min&&nx<zone.max&&ny>=zone.min&&ny<zone.max&&free.has(k)&&!seen.has(k)){seen.add(k);q.push(k);}}}
   assert.equal(seen.size,free.size);
  }
 }
});

test('草丛、近距、射击暴露和终盘雷达不泄漏额外状态',()=>{
 const s=createBrawl();s.map=Array.from({length:26},()=>Array(26).fill(0));Object.assign(s.tanks.A,{x:10,y:10});Object.assign(s.tanks.B,{x:13,y:10,dir:1});s.map[10][13]=4;
 const visible=()=>buildBrawlPlayerState(s,'A').radar.tanks.some(tank=>tank.id==='B');
 assert.equal(visible(),false);s.tanks.B.x=12;assert.equal(visible(),true);s.tanks.B.x=13;
 stepBrawl(s,{B:{move:'stay',fire:true}});s.tick=8;assert.equal(visible(),true);s.tick=9;assert.equal(visible(),false);s.tick=500;assert.equal(visible(),true);
 assert.ok(buildBrawlPlayerState(s,'A').opponents.every(opponent=>opponent.x===undefined&&opponent.hp===undefined));
});

test('非法动作、同步死循环和异步任务分别被识别',()=>{
 assert.throws(()=>createStrictLocalAdapter('function decide(){return {move:"stay",fire:1};}').decide({}),/原始动作/);
 assert.throws(()=>createStrictLocalAdapter('function decide(){while(true){}}').decide({}),error=>error.code==='timeout');
 assert.throws(()=>createLocalAdapter('function decide(){Promise.resolve().then(()=>{while(true){}});return {};}'),/同步/);
});

test('固定动作对局可复现、可导入；修改终局战绩被拒绝',async()=>{
 const config={seed:7,mapId:'ruins',botSources:Array(4).fill(passive),adapterFactory:createStrictLocalAdapter};
 const first=await runBrawl(config),second=await runBrawl(config);assert.deepEqual(first,second);validateBrawlReplay(first);
 assert.ok(first.frames.length<=600);const changed=structuredClone(first);changed.ranking[0].points++;assert.throws(()=>validateBrawlReplay(changed));
 for(const frame of first.frames)for(const tank of Object.values(frame.tanks))if(tank.onField&&tank.respawnTicks===0&&tank.invincibleTicks===16)assert.ok(insideBrawlZone(tank,frame.arena.safeZone));
});

test('评测拒绝新增对手、工作区外路径和其他作者输出',async t=>{
 const entry=author(t);
 await assert.rejects(evaluate(['--bot',entry.bot,'--opponents','harrier,baseline-03,baseline-04']),/固定名单/);
 await assert.rejects(evaluate(['--bot','../other/bot.js']),/工作目录/);
 await assert.rejects(evaluate(['--bot',entry.bot,'--out','entries/baseline-04/evaluation']),/工作目录/);
 await assert.rejects(evaluate(['--bot','entries/baseline-04/bot.js']),/冻结对手/);
});

test('真实小批评测保存身份、源码哈希与回放，正常输局仍是有效局',async t=>{
 const entry=author(t);
  const report=await evaluate(['--bot',entry.bot,'--maps','crossroads','--seeds','97','--slots','0','--out',entry.out]);
  assert.equal(report.summary.matches,1);assert.equal(report.summary.invalid,0);assert.equal(report.rawActionContractChecked,true);
  assert.equal(report.opponents.length,3);assert.equal(report.matches[0].slot,0);assert.ok(report.matches[0].side);assert.equal(report.entrant.sha256.length,64);
});

test('观战服务只提供独立包内的文件，入口和所有模块可下载',async t=>{
 const child=spawn(process.execPath,['engine/server.mjs'],{cwd:root,env:{...process.env,PORT:'0'},windowsHide:true,stdio:['ignore','pipe','pipe']});
 t.after(()=>child.kill());
 const url=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{child.kill();reject(new Error('观战服务启动超时'));},5000);
  let output='';child.stdout.on('data',chunk=>{output+=chunk;const found=output.match(/http:\/\/127\.0\.0\.1:\d+\/brawl.html/);if(found){clearTimeout(timer);resolve(found[0]);}});
  child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`服务提前退出：${code}`));});
 });
 const base=new URL('.',url),page=await fetch(url);assert.equal(page.status,200);assert.ok((await page.text()).includes('四人乱斗'));
 const manifest=checkWorkspace();
 for(const file of manifest.files.filter(file=>file.path.startsWith('engine/')&&/\.(js|css|html|md)$/.test(file.path))){const res=await fetch(new URL(file.path.slice(7),base));assert.equal(res.status,200,file.path);}
 assert.notEqual((await fetch(new URL('../entries/baseline-04/bot.js',base))).status,200);
 assert.notEqual((await fetch(new URL('%2e%2e%2fAGENTS.md',base))).status,200);
});
