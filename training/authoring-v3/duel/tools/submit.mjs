import {resolve,join} from 'node:path';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {entry,context,options} from '../lib/policy.mjs';
import {requireFrozen} from '../lib/ledger.mjs';
import {listReports} from '../lib/journal.mjs';
import {threshold} from '../lib/run.mjs';
import {load} from '../lib/source.mjs';
import {sha256} from '../common/lib/paths.mjs';
import {writeStoredZip} from '../common/lib/zip.mjs';
import {verify} from '../lib/verify-export.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
try{
 const args=options(process.argv.slice(2),['--entry','--candidate']);
 if(!args.entry||!args.candidate)throw new Error('missing --entry or --candidate');
 const ctx=context(root),target=entry(ctx,args.entry),frozen=requireFrozen(target,args.candidate),sourceFile=resolve(target,'candidates',args.candidate,'bot.js');
 if(!existsSync(sourceFile))throw new Error('candidate missing');const source=load(sourceFile);if(source.sha256!==args.candidate||frozen.sha256!==args.candidate)throw new Error('candidate/frozen mismatch');
 const gate=threshold(ctx,target);if(!gate.meets)throw new Error('pilot threshold not met: '+JSON.stringify(gate));
 const holds=listReports(target,'holdout').filter(r=>r.report.source.sha256===args.candidate&&!r.report.games.some(g=>g.outcome==='invalid'));if(!holds.length)throw new Error('no valid holdout');
 const hold=holds.at(-1);if(hold.report.games.length<ctx.policy.holdoutGames)throw new Error('holdout game count short');
 const out=join(target,'submissions',args.candidate);mkdirSync(out,{recursive:true});const files={};
 files['bot.js']=source.bytes;files['strategy.md']=existsSync(join(target,'strategy.md'))?readFileSync(join(target,'strategy.md')):Buffer.from('# '+args.entry+'\n');files['iterations.jsonl']=existsSync(join(target,'iteration-log.jsonl'))?readFileSync(join(target,'iteration-log.jsonl')):Buffer.alloc(0);
 mkdirSync(join(out,'reports'));mkdirSync(join(out,'replays'));
 for(const stage of ['challenge','holdout'])for(const item of listReports(target,stage)){const name=stage+'-'+item.directory.split(/[\\/]/).pop()+'.json';files['reports/'+name]=readFileSync(join(item.directory,'report.json'));}
 for(const g of hold.report.games.slice(0,2)){const name=g.replay.split(/[\\/]/).pop();const p=join(hold.directory,'replays',name);if(existsSync(p))files['replays/'+name]=readFileSync(p);}
 const receipt={schema:'cricket-arena/authoring-v3/receipt/1',sha256:args.candidate,rule:ctx.profile.rules,core:ctx.profile.coreSha256,opponents:ctx.opponents.version,holdoutSha256:sha256(readFileSync(join(hold.directory,'report.json'))),threshold:gate};files['receipt.json']=Buffer.from(JSON.stringify(receipt,null,2)+'\n');
 files['verify-export.mjs']=readFileSync(resolve(root,'tools/verify-export.mjs'));files['lib/verify-export.mjs']=readFileSync(resolve(root,'lib/verify-export.mjs'));
 const manifest={protocol:'cricket-arena/authoring-v3/export/1',sourceSha256:args.candidate,rule:ctx.profile.rules,core:ctx.profile.coreSha256,opponents:ctx.opponents.version,reportCount:Object.keys(files).filter(n=>n.startsWith('reports/')).length,replayCount:Object.keys(files).filter(n=>n.startsWith('replays/')).length,files:Object.entries(files).map(([path,data])=>({path,sha256:sha256(data)}))};files['export-manifest.json']=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
 for(const [name,data] of Object.entries(files)){const f=join(out,name);mkdirSync(join(f,'..'),{recursive:true});if(!existsSync(f))writeFileSync(f,data,{flag:'wx'});}
 const zipFile=join(out,'submission.zip');if(!existsSync(zipFile))writeStoredZip(zipFile,files);console.log('PASS submission '+out+' zip '+zipFile+' '+JSON.stringify(verify(out)));
}catch(error){console.error(error.message);process.exitCode=1;}

