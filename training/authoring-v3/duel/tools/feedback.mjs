import {resolve,join} from 'node:path';
import {existsSync} from 'node:fs';
import {entry,context,options} from '../lib/policy.mjs';
import {listReports} from '../lib/journal.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
try {
 const args=options(process.argv.slice(2),['--entry','--stage']);if(!args.entry)throw new Error('missing --entry');
 for(const stage of args.stage?[args.stage]:['practice','challenge','holdout'])for(const row of listReports(entry(context(root),args.entry),stage).slice(-1)){
  const markdown=join(row.directory,'REPORT.md'),record=join(row.directory,'feedback.json');
  if(!existsSync(markdown)||!existsSync(record))throw new Error('incomplete report');
  console.log('PASS '+stage+' '+markdown);
 }
} catch(error) { console.error(error.message); process.exitCode=1; }

