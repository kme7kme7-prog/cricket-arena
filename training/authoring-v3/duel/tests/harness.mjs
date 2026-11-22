'use strict';
import {resolve,mkdirSync} from 'node:path';
import {writeFileSync,copyFileSync,existsSync} from 'node:fs';
export function build(root,rule='standard'){
 const profile=JSON.parse(require('fs').readFileSync(resolve(root,'engine/profile.json'),'utf8'));
 mkdirSync(resolve(root,'tests/fixtures'),{recursive:true});
 const map=require(resolve(root,'engine/maps.json')).public[0];
 writeFileSync(resolve(root,'tests/fixtures/public.json'),JSON.stringify({map,rule}));
}
