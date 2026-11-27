# Bot API — 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）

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

## 观察对象 `state` 字段（4 人乱斗 2.6.0）

- `state.tick`, `state.maxTicks`（600）, `state.map`（26×26 整数二维数组：`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛 5=基地`）
- `state.self`：`{ id, x, y, dir, lives, hp, onField, fireCooldown, respawnTimer, invulnTimer }`（坦克占 2×2 格，`(x,y)` 为左上角）
- `state.radar`：视野内目标 `{ tanks, bullets }`（草丛隐身与视野范围由核心 `radar.js` 决定）
- `state.arena`：`{ safeZone: { min, max }, nextShrinkTick, zoneDamage }`（缩圈毒区边界；越界会持续扣血！）
- `state.scores`：各席当前得分、击杀与阵亡统计

## 沙箱规则

源码不超过 65,536 字节，必须定义同步函数 `decide(state)`，禁止非确定性/宿主 API（`Date/process/require/import/eval/Function/async/Promise` 等）。
