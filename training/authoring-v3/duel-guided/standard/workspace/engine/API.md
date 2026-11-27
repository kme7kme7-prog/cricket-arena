# Bot API

## 现代参赛协议（你的 `entries/<作品>/bot.js`）

```js
module.exports = {
  reset() {},
  act(observation) {
    const H = observation.armies.length;
    const W = observation.armies[0].length;
    return [1, 0, 0, 0, 0];
  }
};
```

`act(observation)` 必须同步返回五个整数 `[pass, row, col, direction, split]`：

- `pass`: `1` 等待，`0` 移动（即使 `pass = 1`，其余四位也须为合法范围内整数，推荐固定返回 `[1, 0, 0, 0, 0]`）
- `row, col`: 源格坐标（`0 <= row < H`，`0 <= col < W`）
- `direction`: `0` 上、`1` 下、`2` 左、`3` 右
- `split`: `1` 派出一半（`Math.floor(army / 2)`），`0` 派出 `army - 1`（均至少留守 1 兵）

## 观察对象字段（全部棋盘字段均为 `H × W` 二维数组）

- 棋盘数组（用 `obs.armies[r][c]` 读取；**没有** `obs.w` / `obs.h`）：
  - `armies`（整数，迷雾中为 `0`）
  - `owned_cells`、`opponent_cells`、`neutral_cells`、`mountains`、`fog_cells`、`structures_in_fog`、`castles`、`generals`、`visible_cells`（均为布尔二维数组）
  - `owners`（整数二维数组：`-3` 迷雾隐藏、`-2` 山地、`-1` 中立、`0/1` 对应席位）
  - **`supplied_own_cells`**（仅 `duel-supply-3.0.0` 提供，布尔二维数组：`true` 表示该己方格与主城四邻连通并可产兵；`duel-standard-3.0.0` 中为 `undefined`）
- 标量字段：
  - `player`（己方席位 `0` 或 `1`）、`players`（`2`）
  - `owned_land_count`、`owned_army_count`、`opponent_land_count`、`opponent_army_count`（后两者为当前可见敌方统计）
  - `timestep`（当前回合，从 `0` 起）、`maxTurns`（`1800`）、`rules_version`（`cricket-arena/duel-standard-3.0.0` 或 `cricket-arena/duel-supply-3.0.0`）

> **重要对比（避免 0% 走步陷阱）**：`bot-authoring/opponents/*.js` 中的内置陪练是**旧协议平铺视图**（`view.w`、`view.h` 与一维数组 `view.armies[r * view.w + c]`，返回 `null` 或 4 元数组），由引擎兼容层独立运行。参赛 bot 使用的是上方**现代二维数组视图 + 五整数动作**，不要把旧陪练里的 `v.w` / `v.h` 复制到你的 `bot.js` 中。

隐藏格的 `owners` 为 `-3`；山地 owner 为 `-2`；中立为 `-1`；己方/敌方为 `0/1`。主城格即使被雾遮住，己方仍可见自己的主城。
