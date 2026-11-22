'use strict';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {entry,context,options} from '../lib/policy.mjs';
import {saveCandidate,freeze} from '../lib/ledger.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
try {
 const args=options(process.argv.slice(2),['--entry','--candidate']);
 if(!args.entry||!args.candidate)throw new Error('?? --entry ? --candidate');
 const ctx=context(root),target=entry(ctx,args.entry),source=readFileSync(resolve(target,'bot.js'));
 const digest=saveCandidate(target,source).sha256;
 if(digest!==args.candidate)throw new Error('?? bot.js ? SHA ???????');
 freeze(target,digest,{sha256:digest,rule:ctx.profile.rules,core:ctx.profile.coreSha256,opponents:ctx.opponents.version,node:process.version,frozenAt:new Date().toISOString()});
 console.log('PASS ??? '+digest);
} catch(error) { console.error(error.message); process.exitCode=1; }
