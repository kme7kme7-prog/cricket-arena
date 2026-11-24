import {resolve,join} from 'node:path';
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {entry,context,options} from '../lib/policy.mjs';
import {requireFrozen} from '../lib/ledger.mjs';
import {load} from '../lib/source.mjs';
import {execute} from '../lib/run.mjs';
import {sha256} from '../common/lib/paths.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
try {
 const args=options(process.argv.slice(2),['--entry','--candidate']);
 if(!args.entry||!args.candidate)throw new Error('missing args');
 const ctx=context(root),target=entry(ctx,args.entry),frozen=requireFrozen(target,args.candidate),file=resolve(target,'candidates',args.candidate,'bot.js');
 if(!existsSync(file)||load(file).sha256!==args.candidate||frozen.sha256!==args.candidate)throw new Error('frozen source mismatch');
 const dir=join(target,'holdout-commitments');mkdirSync(dir,{recursive:true});
 const commit=join(dir,args.candidate+'.json');let claim;
 if(existsSync(commit))claim=JSON.parse(readFileSync(commit,'utf8'));
 else{
  const hash=createHash('sha256').update(JSON.stringify({candidate:args.candidate,core:ctx.profile.coreSha256,pool:ctx.opponents.version})).digest('hex'),seeds=[];
  for(let i=0;seeds.length<2;i++){const n=3300000+(parseInt(hash.slice((i%60)*2,(i%60)*2+2),16)+i*17)%1000;if(!seeds.includes(n))seeds.push(n);}
  claim={candidate:args.candidate,seeds,rule:ctx.profile.rules,core:ctx.profile.coreSha256,opponents:ctx.opponents.version,seats:[0,1],frozen};
  writeFileSync(commit,JSON.stringify(claim,null,2)+'\n',{flag:'wx'});
 }
 const holdoutOpponents=ctx.opponents.opponents.filter(o=>o.tier==='rookie').slice(0,1).map(o=>o.id).concat(ctx.opponents.opponents.filter(o=>o.tier==='elite').slice(0,1).map(o=>o.id));const config={opponents:holdoutOpponents,group:'pilot',seeds:claim.seeds,sizes:[14],seats:[0,1]};
 const report=await execute(ctx,{entry:target,stage:'holdout',sourceFile:file,config,budget:{maxTurns:ctx.profile.maxTurns,turnMs:ctx.profile.turnMs,maxGames:ctx.profile.maxGames}});
 if(report.games.some(g=>g.outcome==='invalid'))throw new Error('holdout contains technical faults');
 if(sha256(readFileSync(file))!==args.candidate)throw new Error('source changed during holdout');
 console.log('PASS holdout valid='+report.summary.valid);
} catch(error) { console.error(error.message); process.exitCode=1; }

