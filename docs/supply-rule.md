# 断粮规则

> 原文件已丢失，本文按冻结内核 `internal.js`（SHA `0378eca6…`）与
> `supply.js` 的实际实现重写。

## 一句话

一块领地要**沿己方地块上下左右连回己方主城**，才会在产兵回合增兵。

## 具体行为

- 断供时**兵力保留**，也**仍能行动**。只是停止增兵。
- 重新接通后，**从下一次产兵开始**恢复。
- 胜负条件不变：夺取对方主城。
- 对角**不算**连通，只算上下左右。

## 实现

`core/supply.js` 的 `suppliedCells(state, seat)` 从每个存活主城做一次 BFS：

```js
// 从每个存活主城出发，沿同 owner 的正交邻格扩散
for (start of queue) {
  for ([dr, dc] of DIRS) {
    if (marked[next] || owner[next] !== owner[index]) continue;
    marked[next] = 1; queue[end++] = next;
  }
}
```

然后：

- `observe(state, seat)` 把它写进 `observation.supplied_own_cells`（只有自己那席）
- `frame(state)` 传**两席**的连通掩码，所以观赛页看到的是权威结果
- `step(state, actions)` 调 `core.tick(state, actions, suppliedCells)`，产兵时跳过断供格

冻结内核 `internal.js` 和原版**逐字节相同**，断供完全是这一层加上去的。

## 观赛

- 断供地块显示斜纹（`.cut-mark` / `supplies === false`）
- 战报里单列「N 格失去补给 / 恢复补给」，点一下跳到那一回合
- 图例有「断供」一项，只在非原版规则下显示

## 已验证

同一组选手、同一张图、同一批动作，跑原版和断粮：

```
standard | 第 174 回合，蓝方夺取对方主城
supply   | 第 174 回合，蓝方夺取对方主城
```

两局一样，是因为断供还没发生就结束了。跑 120 回合内会出现分歧：

```
first differing frame: 114
differing cells in that frame: 21
示例：{turn:114, cell:21, standard:"1/1/true", supply:"1/1/false"}
```

即：第 114 帧有 21 格在原版是 `supplied: true`，在断粮是 `false`。规则确实生效。
