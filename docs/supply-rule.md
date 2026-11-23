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

用 `tools/verify-supply.cjs` 做隔离验证：手工铺一条第 0 行 0..6 列的走廊，
主城在 (0,0)，再把 (0,3) 变中立。

```
| rule     | connected       | after the hole | cut tiles |
| standard | Y Y Y Y Y Y Y   | Y Y Y · Y Y Y  |     0     |
| supply   | Y Y Y Y Y Y Y   | Y Y Y · n n n  |     3     |
```

原版仍把 7 格全判为连通（它根本没有补给概念），断粮把洞口以东恰好 3 格判为断供。

**不要用实战对局来验这条规则。** 实测 4 组选手 × 4 个回合上限、三张公开图，
断供格数全部为 0 —— 贪婪扩张总把领地连成一片，连成一片就不会断供。
要看到断供，得有人主动去切对方的补给线。
