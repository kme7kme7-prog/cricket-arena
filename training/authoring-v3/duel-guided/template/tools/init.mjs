import fs from 'node:fs';
import path from 'node:path';
import {checkWorkspace, entryDir} from './lib/common.mjs';

try {
  checkWorkspace();
  const dir = entryDir(process.argv[2]);
  if (fs.existsSync(dir)) throw new Error('作品目录已存在，不覆盖');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'bot.js'),
    '// 双人将军棋机器人：读取己方观察，返回 [1,0,0,0,0] 等待或 [0,行,列,方向,半军]。\n' +
    '// 观察字段与二维数组形状见 engine/API.md。先实现简单扩张，再用 evaluate 复盘。\n' +
    'let memory = null;\n' +
    'function reset() { memory = null; }\n' +
    'function act(view) {\n' +
    '  if (!memory || memory.turn >= view.timestep) memory = {turn: -1};\n' +
    '  memory.turn = view.timestep;\n' +
    '  const h = view.armies.length, w = view.armies[0].length;\n' +
    '  for (let r = 0; r < h; r++) {\n' +
    '    for (let c = 0; c < w; c++) {\n' +
    '      if (!view.owned_cells[r][c] || view.armies[r][c] <= 1) continue;\n' +
    '      for (const [dr, dc, d] of [[-1,0,0],[1,0,1],[0,-1,2],[0,1,3]]) {\n' +
    '        const nr = r + dr, nc = c + dc;\n' +
    '        if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;\n' +
    '        if (view.mountains[nr][nc] || view.owned_cells[nr][nc]) continue;\n' +
    '        return [0, r, c, d, 0];\n' +
    '      }\n' +
    '    }\n' +
    '  }\n' +
    '  return [1, 0, 0, 0, 0];\n' +
    '}\n' +
    'module.exports = {act, reset};\n', {flag: 'wx'});
  fs.writeFileSync(path.join(dir, 'strategy.md'),
    '# 策略\n\n## 当前版本的假设\nTODO：用一两句写清这一版想验证什么，以及为什么认为它可行。\n\n## 取舍与弱点\nTODO：哪些情况会输；还没有验证的边界。第一版能跑只说明训练可以开始，不说明任务完成。\n\n## 迭代记录\n每个有意义的版本都记录：假设 → 改动 → 结果 → 下一个假设。主持端复核会读这里和 iteration-log.jsonl。\n\n- TODO 版本/日期：假设 → 改动 → 结果 → 下一个假设\n\n## 实测\nTODO：记录实际跑过的阶段、种子、对手和结论；没有运行就不要写成绩。\n',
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
