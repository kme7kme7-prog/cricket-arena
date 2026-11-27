# Bot API — 经典双人坦克（Classic Duel Tanks 2.3.0）

## 导出协议（同步全局函数 `decide(state)`）

```js
function decide(state) {
  // 返回 { move, fire, intent? }
  // move ∈ 'up' | 'right' | 'down' | 'left' | 'stay'
  // fire: boolean
  // intent: 可选调试标签字符串（advance/flank/hold/pursue/retreat/resupply/defend/siege）
  return { move: 'up', fire: false, intent: 'advance' };
}
```

方向编码（`dir` 字段）：`0 = up (↑)`、`1 = right (→)`、`2 = down (↓)`、`3 = left (←)`。
可用 `node tools/inspect-replay.mjs --replay <path> --turn <N> --seat <S> --show-input` 直接打印引擎该拍送给 `decide(state)` 的实收 JSON。

## 观察对象 `state` 字段（1v1 经典对决 2.3.0，与 `engine/tank/core/sim.js` 严格一致）

- **顶层字段**：
  - `state.tick`：当前拍数（`0..1799`，单局上限固定 `1800`；**没有** `state.maxTicks`！）
  - `state.mapId`：`'m1' | 'm2' | 'm3'`
  - `state.map`：`26×26` 整数二维数组（`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛 5=基地`）
  - `state.random`：确定性非负整数随机数
- `state.self`：
  `{ x, y, dir, lives, respawnTicks, invincibleTicks, fireCooldown }`
  - 坦克占 `2×2` 格，`(x, y)` 为左上角；阵亡复活期间 `respawnTicks > 0`（字段不是 `respawnTimer` / `invulnTimer`，也没有 `side` / `onField`；可用 `base.y > 13` 区分 A/B 阵营）。
- `state.enemy`：`{ lives, respawnTicks }`
- `state.base`（己方基地）：`{ x, y, hp, maxHp, shieldTicks, lastHitTick, alert }`（`2×2`，满血 `5`；A 基地 `(12,24)`，B 基地 `(12,0)`）
- `state.enemyBase`（敌方基地）：`{ x, y, hp, maxHp, shieldTicks, lastHitTick }`
- `state.radar`：己方坦克视野内敌军与子弹（切比雪夫距 `<= 6`；敌方任一格踩草即隐身）
  - `radar.tanks`：`[{ x, y, dir, invincibleTicks }]`
  - `radar.bullets`：`[{ x, y, dir }]`
- `state.baseRadar`：己方基地近距预警雷达（`range: 5`，可穿透草丛发现贴家敌人）
  - `{ range: 5, tanks: [{ x, y, dir, invincibleTicks }], bullets: [{ x, y, dir }] }`

## 沙箱规则

源码不超过 65,536 字节，必须定义同步函数 `decide(state)`，禁止非确定性/宿主 API（`Date/process/require/import/eval/Function/async/Promise` 等）。
