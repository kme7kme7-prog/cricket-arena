import {mkdirSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {entry} from '../lib/policy.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
try {
 const name=process.argv[2],target=entry({root},name);
 if(existsSync(target))throw new Error('entry directory already exists');
 mkdirSync(target,{recursive:true});
 writeFileSync(join(target,'bot.js'),readFileSync(new URL('../bot-authoring/starter-bot.js', import.meta.url), 'utf8'),{flag:'wx'});
 writeFileSync(join(target,'strategy.md'),'# '+name+'\n\n## Strategy\n\nTODO.\n',{flag:'wx'});
 writeFileSync(join(target,'iteration-log.jsonl'),'',{flag:'wx'});
 mkdirSync(join(target,'candidates'));mkdirSync(join(target,'evaluations'));
 console.log('PASS created entries/'+name);
} catch(error) { console.error(error.message); process.exitCode=1; }

