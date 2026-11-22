import {resolve} from 'node:path';
import {confined,json} from '../common/lib/paths.mjs';
import {options,integers} from '../common/lib/args.mjs';
export {options,integers};
export function context(rootFile){
 const root=resolve(rootFile);
 return {root,
  manifest:json(confined(resolve(root,'workspace-manifest.json'),root)),
  policy:json(confined(resolve(root,'bot-authoring/authoring-policy.json'),root)),
  opponents:json(confined(resolve(root,'bot-authoring/'+String.fromCharCode(0x8bad,0x7ec3,0x5bf9,0x624b,0x6e05,0x5355)+'.json'),root)),
  profile:json(confined(resolve(root,'engine/profile.json'),root))};
}
export function entry(ctx,name){
 if(!/^[a-z][a-z0-9-]{0,39}$/.test(String(name||'')))throw new Error('invalid entry name');
 return confined(resolve(ctx.root,'entries',name),ctx.root);
}
export function relative(ctx,target){return resolve(target).slice(resolve(ctx.root).length+1).replaceAll('\\','/');}
export function opponent(ctx,id){const row=ctx.opponents.opponents.find(x=>x.id===id);if(!row)throw new Error('opponent not public: '+id);return row;}
