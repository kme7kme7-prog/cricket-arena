'use strict';

// 可直接修改的示例：每回合找一条能扩张或攻击的移动，否则等待。
// 只能使用传入的己方观察；不要尝试读取文件、网络或其他选手状态。
function reset() {
  // 每局由独立 Node 子进程监督执行，并在首回合前调用一次。若添加记忆，请在这里清空。
}

function act(observation) {
  const armies = observation.armies;
  const owned = observation.owned_cells;
  const height = armies.length;
  const width = armies[0].length;
  const directions = [[-1, 0], [1, 0], [0, -1], [0, 1]]; // 上、下、左、右
  let best = null;
  let bestScore = -Infinity;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      if (!owned[row][col] || armies[row][col] <= 1) continue;
      for (let direction = 0; direction < 4; direction++) {
        const nr = row + directions[direction][0];
        const nc = col + directions[direction][1];
        if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
        if (observation.mountains[nr][nc] || observation.structures_in_fog[nr][nc]) continue;
        if (owned[nr][nc]) continue; // 这个最小示例只向非己方格扩张。

        const moving = armies[row][col] - 1;
        if (moving <= armies[nr][nc]) continue; // 留 1 兵，且必须能占领目标。
        let score = moving - armies[nr][nc];
        if (observation.opponent_cells[nr][nc]) score += 1000;
        if (observation.generals[nr][nc] && observation.opponent_cells[nr][nc]) score += 10000;
        if (score > bestScore) {
          bestScore = score;
          best = [0, row, col, direction, 0]; // 0=行动，0=尽量带走全部可动兵力
        }
      }
    }
  }
  return best || [1, 0, 0, 0, 0]; // 无合法扩张时等待。
}

module.exports = {reset, act};
