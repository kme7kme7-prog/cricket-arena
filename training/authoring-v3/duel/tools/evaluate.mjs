import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {entry,context,options} from '../lib/policy.mjs';
import {load} from '../lib/source.mjs';
import {execute} from '../lib/run.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
try {
 const args=options(process.argv.slice(2),['--entry','--stage','--opponents','--group','--seeds','--sizes','--reason']);
 if(!args.entry||!args.stage||!['practice','challenge'].includes(args.stage))throw new Error('usage: --entry NAME --stage practice|challenge');
 const ctx=context(root),target=entry(ctx,args.entry),file=resolve(target,'bot.js');
 if(!existsSync(file))throw new Error('missing bot.js');load(file);
 const config={opponents:args.opponents?args.opponents.split(','):undefined,group:args.group??'challenge',
  seeds:(args.seeds??'12010,12011,12012,12013,12014,12015').split(',').map(Number),
  sizes:(args.sizes??'14,18,22').split(',').map(Number),seats:[0,1],reason:args.reason??''};
 const report=await execute(ctx,{entry:target,stage:args.stage,sourceFile:file,config,budget:{maxTurns:ctx.profile.maxTurns,turnMs:ctx.profile.turnMs,maxGames:ctx.profile.maxGames}});
 console.log('SUMMARY '+JSON.stringify(report.summary));
} catch(error) { console.error(error.message); process.exitCode=1; }

