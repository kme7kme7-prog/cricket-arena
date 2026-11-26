import {existsSync,realpathSync,lstatSync,readFileSync} from 'node:fs';
import {resolve,dirname,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

export const root=fileURLToPath(new URL('../',import.meta.url));
export const hash=data=>createHash('sha256').update(data).digest('hex');
export function inside(parent,target){const rel=relative(parent,target);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+sep)&&!rel.startsWith(sep)&&!/^\w:/.test(rel);}
export function safePath(input,parent=root){
 const target=resolve(root,input);
 if(!inside(parent,target))throw new Error('路径必须位于指定工作目录内');
 let existing=target;while(!existsSync(existing))existing=dirname(existing);
 const actual=realpathSync(existing),actualParent=realpathSync(parent);
 if(actual!==actualParent&&!inside(actualParent,actual))throw new Error('链接或目录跳转超出工作区');
 if(existsSync(target)&&lstatSync(target).isSymbolicLink())throw new Error('不接受符号链接');
 return target;
}
export function checkWorkspace(){
 if(Number(process.versions.node.split('.')[0])<22)throw new Error('需要 Node.js 22 或更新版本');
 const manifest=JSON.parse(readFileSync(new URL('../workspace-manifest.json',import.meta.url),'utf8'));
 for(const file of manifest.files){if(hash(readFileSync(safePath(file.path)))!==file.sha256)throw new Error(`固定文件已改变：${file.path}。请恢复原工作区，不改引擎或训练对手。`);}
 return manifest;
}
export function trainingRoster(){
 const policy=JSON.parse(readFileSync(new URL('../bot-authoring/训练对手清单.json',import.meta.url),'utf8'));
 if(policy.policyId!=='fixed-training-2026-10-09'||!policy.defaultDeny||policy.allowedOpponents.length!==7)throw new Error('训练名单不符合当前起跑线');
 for(const opponent of policy.allowedOpponents){if(hash(readFileSync(safePath(opponent.path)))!==opponent.sha256)throw new Error(`训练对手版本不一致：${opponent.id}`);}
 return policy;
}
