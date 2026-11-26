import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {join,relative} from 'node:path';
import {root,safePath,checkWorkspace,trainingRoster} from './paths.mjs';
try{
 checkWorkspace();const policy=trainingRoster(),name=process.argv[2];
 if(!/^[a-z][a-z0-9-]{0,39}$/.test(name||'')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name))throw new Error('命令：node tools/init.mjs <尚未占用的英文作品代号>');
 if(policy.allowedOpponents.some(opponent=>opponent.id===name))throw new Error('这个名称属于冻结对手');
 const target=safePath(join('entries',name));if(existsSync(target))throw new Error('目录已存在，请选择新名称，不覆盖其他作品');
 mkdirSync(target);
 writeFileSync(join(target,'bot.js'),'// 接口占位，必须改为自己的竞争策略。\nfunction decide(state){return {move:"stay",fire:false,intent:"hold"};}\n',{flag:'wx'});
 writeFileSync(join(target,'strategy.md'),`# ${name}\n\n作者模型：待填写\n规则：四人 2.6.0\n\n核心策略、取舍、弱点、实际测试与最终文件：待完成。\n`,{flag:'wx'});
 console.log(`已创建 ${relative(root,target)}。bot.js 目前只验证接口，不能作为完成作品。`);
}catch(error){console.error(error.message);process.exitCode=1;}
