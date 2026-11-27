# Bot API

作品导出：

```js
module.exports = {
  reset() {},
  act(observation) { return [1, 0, 0, 0, 0]; }
};
```

`act` 必须同步返回五个整数 `[pass,row,col,direction,split]`：

- `pass`: 1 等待，0 移动
- `row,col`: 源格坐标
- `direction`: 0 上、1 下、2 左、3 右
- `split`: 1 半军，0 全军（均按规则至少留守 1）

观察是二维数组：`armies`、`owned_cells`、`opponent_cells`、`neutral_cells`、`mountains`、`fog_cells`、`structures_in_fog`、`castles`、`generals`、`visible_cells`、`owners`。标量包括 `player`、`players=2`、`owned_land_count`、`owned_army_count`、`opponent_land_count`、`opponent_army_count`、`timestep`、`maxTurns`、`rules_version`。断粮版额外有 `supplied_own_cells`。

隐藏格的 `owners` 为 -3；山地 owner 为 -2；中立为 -1；己方/敌方为 0/1。主城格即使被雾遮住，己方仍可见自己的主城。
