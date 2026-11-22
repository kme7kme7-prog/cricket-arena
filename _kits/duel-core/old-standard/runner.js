'use strict';

// 跨平台 Node stdio 模板：由本地练习 CLI 启动，不是网络服务或沙箱。
// stdout 只写协议；调试请用 console.error。每个 observation 同步返回一个 action。
const path = require('node:path');
const readline = require('node:readline');

if (process.argv.includes('--smoke')) {
  const {spawnSync} = require('node:child_process');
  const run = spawnSync(process.execPath, [__filename, '--smoke-child'], {
    stdio: 'inherit', timeout: 2000, killSignal: 'SIGKILL', windowsHide: true,
  });
  if (run.error) console.error(run.error.code === 'ETIMEDOUT' ? '冒烟超过 2 秒，进程已终止' : run.error.message);
  process.exit(run.status ?? 1);
}

const bot = require(path.join(__dirname, 'bot.js'));

if (typeof bot.act !== 'function') throw new Error('bot.js 必须导出 act(observation)');

function validAction(action, observation) {
  if (!Array.isArray(action) || action.length !== 5 || !action.every(Number.isInteger)) return false;
  const [pass, row, col, direction, split] = action;
  if (![0, 1].includes(pass) || ![0, 1].includes(split) || direction < 0 || direction > 3) return false;
  const armies = observation && observation.armies;
  return Array.isArray(armies) && armies.length > 0 && Array.isArray(armies[0]) &&
    row >= 0 && row < armies.length && col >= 0 && col < armies[0].length;
}

const SAMPLE_OBSERVATION = {
  // 3×3 可见图：己方主城 (1,1) 与右格相邻；turn 2 主城刚产兵为 2。
  armies: [[0,0,0],[0,2,1],[0,0,0]],
  generals: [[false,false,false],[false,true,false],[false,false,false]],
  castles: [[false,false,false],[false,false,false],[false,false,false]],
  mountains: [[true,false,false],[false,false,false],[false,false,false]],
  neutral_cells: [[false,true,true],[true,false,false],[true,true,true]],
  owned_cells: [[false,false,false],[false,true,true],[false,false,false]],
  opponent_cells: [[false,false,false],[false,false,false],[false,false,false]],
  fog_cells: [[false,false,false],[false,false,false],[false,false,false]],
  structures_in_fog: [[false,false,false],[false,false,false],[false,false,false]],
  owned_land_count: 2,
  owned_army_count: 3,
  opponent_land_count: 0,
  opponent_army_count: 0,
  timestep: 2,
};

function runSmoke() {
  const fs = require('node:fs');
  const extras = path.join(__dirname, 'smoke-observation.json');
  if (fs.existsSync(extras)) Object.assign(SAMPLE_OBSERVATION, JSON.parse(fs.readFileSync(extras, 'utf8')));
  if (typeof bot.reset === 'function') bot.reset();
  const action = bot.act(SAMPLE_OBSERVATION);
  if (action && typeof action.then === 'function') throw new Error('act 必须同步返回动作');
  if (!validAction(action, SAMPLE_OBSERVATION)) throw new Error('冒烟动作编码或坐标非法');
  if (action[0] === 0) {
    const [, row, col, direction] = action;
    const delta = [[-1,0],[1,0],[0,-1],[0,1]][direction];
    const nr = row + delta[0], nc = col + delta[1];
    if (!SAMPLE_OBSERVATION.owned_cells[row][col] || SAMPLE_OBSERVATION.armies[row][col] <= 1 ||
        nr < 0 || nr >= 3 || nc < 0 || nc >= 3 || SAMPLE_OBSERVATION.mountains[nr][nc]) {
      throw new Error('冒烟动作不是从己方可动格到可通行格的合法移动');
    }
  }
  console.log('离线冒烟通过：' + JSON.stringify(action));
}

if (process.argv.includes('--smoke-child')) {
  runSmoke();
} else {
  const lines = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
  lines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.type === 'reset') {
        if (typeof bot.reset === 'function') bot.reset();
        process.stdout.write(JSON.stringify({ok: true}) + '\n');
        return;
      }
      if (message.type !== 'act') throw new Error('未知消息类型');
      const action = bot.act(message.observation);
      if (action && typeof action.then === 'function') throw new Error('act 必须同步返回动作');
      if (!validAction(action, message.observation)) {
        throw new Error('动作必须是 [pass,row,col,direction,split] 五个合法整数');
      }
      process.stdout.write(JSON.stringify({action}) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({error: String(error.message || error)}) + '\n');
    }
  });
}
