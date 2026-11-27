# Bot API — 经典双人坦克（Classic Duel Tanks 2.3.0）

## 导出协议（同步全局函数 `decide(state)`）

```js
function decide(state) {
  // 返回 { move, fire, intent? }
  // move ∈ 'up' | 'right' | 'down' | 'left' | 'stay'
  // fire: boolean
  // intent: 可选调试标签字符串
  return { move: 'up', fire: false, intent: 'advance' };
}
```

## 观察对象 `state` 字段（1v1 经典对决 2.3.0）

- `state.tick`, `state.maxTicks`（1800）, `state.map`（26×26 整数二维数组：`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛 5=基地`）
- `state.self`：`{ side, x, y, dir, lives, onField, fireCooldown, respawnTimer, invulnTimer }`（坦克占 2×2 格，`(x,y)` 为左上角）
- `state.base` / `state.enemyBase`：双方基地坐标与血量 `{ x, y, hp }`（满血 5，归零即判负）
- `state.radar`：己方坦克视野内敌军与子弹 `{ tanks, bullets }`
- `state.baseRadar`：己方基地周边预警雷达 `{ tanks, bullets }`

## 沙箱规则

源码不超过 65,536 字节，必须定义同步函数 `decide(state)`，禁止非确定性/宿主 API（`Date/process/require/import/eval/Function/async/Promise` 等）。
