import {resolve} from 'node:path';
import {assertWorkspace,json} from '../common/lib/paths.mjs';
const root=resolve(new URL('../',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
const manifest=json(resolve(root,'workspace-manifest.json'));
assertWorkspace(root,manifest);
console.log('PASS workspace files verified: '+manifest.files.length+' files; protocol '+manifest.protocol);

