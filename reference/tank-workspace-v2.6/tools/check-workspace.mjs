import {checkWorkspace,trainingRoster} from './paths.mjs';
try{const manifest=checkWorkspace(),policy=trainingRoster();console.log(`工作区完整：${manifest.files.length} 份固定文件；规则 ${policy.engineVersion}；七名训练对手哈希一致。`);}
catch(error){console.error(error.message);process.exitCode=1;}
