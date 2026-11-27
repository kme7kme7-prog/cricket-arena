import fs from 'node:fs';
import path from 'node:path';
import * as D from '../engine/driver.mjs';
import {checkWorkspace, entryDir} from './lib/common.mjs';

try {
  checkWorkspace();
  const dir = entryDir(process.argv[2]);
  if (fs.existsSync(dir)) throw new Error('作品目录已存在，不覆盖');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'bot.js'), D.starterSource() + '\n', {flag: 'wx'});
  fs.writeFileSync(path.join(dir, 'strategy.md'),
    '# 策略\n\n## 当前版本的假设\nTODO：用一两句写清这一版想验证什么，以及为什么认为它可行。\n\n## 取舍与弱点\nTODO：哪些情况会输；还没有验证的边界。第一版能跑只说明训练可以开始，不说明任务完成。\n\n## 迭代记录\n每个有意义的版本都记录：假设 → 改动 → 结果 → 下一个假设。主持端复核会读这里和 iteration-log.jsonl。\n\n- TODO 版本/日期：假设 → 改动 → 结果 → 下一个假设\n\n## 实测\nTODO：记录实际跑过的阶段、种子、地图与结论；没有运行就不要写成绩。\n',
    {flag: 'wx'});
  fs.writeFileSync(path.join(dir, 'iteration-log.jsonl'), '', {flag: 'wx'});
  fs.writeFileSync(path.join(dir, 'entry.json'), JSON.stringify({
    schema: 'cricket-arena/authoring-entry/1',
    entry: process.argv[2],
    created_at: new Date().toISOString(),
    note: 'created_at 是软时间预算的起点；预算是提醒，不是限制。'
  }, null, 2) + '\n', {flag: 'wx'});
  console.log('created entries/' + process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
