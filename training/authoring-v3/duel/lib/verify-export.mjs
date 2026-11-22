import {resolve,join} from 'node:path';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
export const sha256=v=>createHash('sha256').update(v).digest('hex');
export function verify(directory){
 const root=resolve(directory),manifest=JSON.parse(readFileSync(join(root,'export-manifest.json'),'utf8'));
 if(manifest.protocol!=='cricket-arena/authoring-v3/export/1')throw new Error('wrong export protocol');
 for(const f of manifest.files){const p=join(root,f.path);if(!existsSync(p)||sha256(readFileSync(p))!==f.sha256)throw new Error('export hash mismatch: '+f.path);}
 const reports=readdirSync(join(root,'reports')).filter(n=>n.startsWith('holdout-'));
 if(!reports.length)throw new Error('missing holdout report');
 const hold=JSON.parse(readFileSync(join(root,'reports',reports[0]),'utf8'));
 if(hold.source.sha256!==manifest.sourceSha256)throw new Error('report source mismatch');
 for(const g of hold.games.slice(0,2)){const file=join(root,'replays',g.replay.split(/[\\/]/).pop());if(!existsSync(file))continue;const replay=JSON.parse(readFileSync(file,'utf8'));if(!Array.isArray(replay.frames)||replay.frames.at(-1).turn!==g.turns)throw new Error('replay fingerprint mismatch');}
 return {sourceSha256:manifest.sourceSha256,core:manifest.core,reports:manifest.reportCount,replays:manifest.replayCount,files:manifest.files.length};
}

