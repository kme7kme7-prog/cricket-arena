# Bot API — 经典四人坦克乱斗（Classic Brawl Tanks 2.6.0）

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

## 观察对象 `state` 字段（4 人乱斗 2.6.0，与 `engine/tank/core/brawl.js` 严格一致）

- **顶层字段**：
  - `state.mode`：恒为 `'brawl'`
  - `state.tick`：当前拍数（`0..599`，总上限在 `state.arena.totalTicks === 600`；**没有** `state.maxTicks`！）
  - `state.mapId`：`'crossroads' | 'islands' | 'ruins'`
  - `state.map`：`26×26` 整数二维数组（`0=空地 1=砖墙 2=钢墙 3=水域 4=草丛`）
  - `state.random`：确定性非负整数随机数（由引擎按 `seed/tick/id` 派生）
- `state.self`：
  `{ id, x, y, dir, lives, hp, maxHp, onField, respawnTicks, invincibleTicks, fireCooldown, hurtTicks, rapidTicks }`
  - 坦克占 `2×2` 格，`(x, y)` 为左上角；注意字段名为 `respawnTicks` / `invincibleTicks`（不是 `respawnTimer` / `invulnTimer`）。
- `state.opponents`（3 名对手数组）与 `state.scoreboard`（全部 4 席数组，**不是** `state.scores`）：
  每项 `{ id, points, damage, kills, deaths, status, lives, respawnTicks }`
- `state.radar`：
  - `radar.tanks`：视野内敌车数组 `{ id, x, y, dir, hp, maxHp, invincibleTicks, hurtTicks, rapidTicks }`（切比雪夫距 `<= 6` 且未踩草，或距 `<= 2` 近距反隐，或敌方刚开火 `8` 拍内暴露，或 `arena.radarPulse === true`）
  - `radar.bullets`：切比雪夫距 `<= 6` 的在飞子弹 `{ x, y, dir }`（**重要：不含 `owner` 归属字段！己方射出的子弹在后续拍也会出现在 `radar.bullets` 中**，请自行追踪己方发射的子弹航迹以免误闪己弹）
- `state.arena`：
  `{ mode: 'brawl', totalTicks: 600, phase: 'skirmish'|'collapse'|'finale', safeZone: { min, max, nextShrinkTick, nextMin }, radarPulse, supply, nextDropTick }`
  - `supply` 为 `null` 或 `{ id, x, y, type: 'repair'|'rapid', appearTick, expireTick, available }`（`2×2` 区域）

### 雷达探测规则速查

| 条件 | 是否可见 `radar.tanks` | 备注 |
|---|---|---|
| 切比雪夫距 `<= 6` 且敌车未踩草 | 是 | 以两车左上角坐标之差 `max(|dx|,|dy|)` 计 |
| 切比雪夫距 `<= 2`（近距反隐） | 是 | 即使踩草也可见 |
| 敌方刚开火 `8` 拍内 | 是 | 全图暴露 |
| `arena.radarPulse === true` | 是 | `t>=450` 周期扫场，`t>=500` 常亮 |
| 其余情况 | 否 | 需靠记忆/预测追踪 |

### 回放动作格式与确定性随机数
- 回放 `replay.moves[t][seat]` 按席位索引 `0..3` 对应 `A/B/C/D`，保存该拍规范化后的 `{ move, fire, intent? }`。
- `state.random` 为引擎按 `(seed, tick, side)` 派生的确定性非负整数，跨回放严格复现。

## 沙箱规则

源码不超过 65,536 字节，必须定义同步函数 `decide(state)`，禁止非确定性/宿主 API（`Date/process/require/import/eval/Function/async/Promise` 等）。
