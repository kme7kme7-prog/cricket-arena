# Bot API — 迷宫坦克动荡（cricket-arena/maze-tanks-1.3.0/ffa）

## 导出协议（ESM 风格，沙箱内运行，禁止 import/require）

```js
export const name = 'my-tank';
export function reset(info) {
  // info: { seat, players: 4, rounds: 7, actEvery: 1, rules, rulesVersion }
}
export function act(view, seat) {
  // 返回 { move: -1|0|1, turn: -1|0|1, fire: boolean }
  // 或 5-bit 整数掩码：FWD=1, BACK=2, LEFT=4, RIGHT=8, FIRE=16
  return { move: 1, turn: 0, fire: false };
}
```

## 观察对象 `view` 字段（全图完全信息，无战争迷雾）

- **全局字段**：
  - `view.rulesVersion`, `view.seat`, `view.tick`, `view.round`, `view.roundsTotal`（7）, `view.roundTick`（0..2250）, `view.phase`（`'play'|'end'|'over'`）
  - `view.scores`：各席累计回合胜场数组；`view.roundKills`：本回合各席击杀数数组（超时决胜依据）
- **`view.me` 与 `view.tanks[0..3]`**（按 seat 0..3 稳定排序）：
  - `seat, alive, x, y`（世界像素单位，1 格 = `cell = 60`）
  - `heading`（整数 `0..4095`，对应弧度 `heading * 2*Math.PI / 4096`；`angle/dirX/dirY` 为同源冗余便捷字段，瞄准扫描应以整数 `heading` 与 `tankTurn=64` 为准）
  - `vx, vy`（上一 tick 实际位移，单位/tick）
  - `cooldown`（`0` 时本拍即可开火；冷却在每 tick 末尾递减）
  - `weapon`（`null | 'gatling' | 'laser' | 'frag' | 'missile' | 'mine'`）, `charges`, `bulletsOut`（在飞普通子弹数）
  - `gatlingLeft`（加特林剩余连发数）, `shellId`（在飞破片母弹 id，非 0 时按 `fire` 引爆且不可射普通弹）, `laserCharge`（激光蓄力剩余拍数 `0..18`，`>0` 时本车锁定不能移动/转向）
  - `score`, `roundKills`
- **`view.shots`**（在飞弹药）：
  - `{ id, kind, owner, x, y, vx, vy, heading, speed, radius, ttl, age, ownerSafe, target, bouncesLeft }`
  - **关键字段**：
    - `bouncesLeft`：**所有弹种均有界反弹**（`>= 0`；`0` 表示下一次碰墙即被吸收/销毁，`-1` 仅作兼容保留）
    - `ownerSafe`：普通/加特林/破片/导弹刚出膛时为 `true`，弹体离开炮主 `OBB + r + tankSpeed + 0.5` 后变为 `false`（之后撞回自己会自爆！）
    - `target`：导弹当前锁定的敌方席位号（未锁定或非导弹为 `-1`）
- **`view.chargeBeams`**（正在蓄力的激光预警射线，全场可见！）：
  - `[{ owner, points: [x0,y0,x1,y1,...], fireIn }]`（`fireIn` 从 `18` 倒数到 `1`，下拍归零瞬间沿该折线爆发杀伤光束）
- **`view.beams`**：已激发激光的视觉余晖 `[{ owner, points, ttl }]`
- **`view.mines`**：`{ id, owner, x, y, radius, armed, armIn, ttl, ownerSafe }`（`armIn === 0` 后进入触发状态）
- **`view.crates`**：`{ id, weapon, x, y, radius, cell }`（按地图对称轴成对/成四同武器刷新）
- **`view.maze`**：`{ cols, rows, cell, wallThickness, symmetry, v, h, walls, cellAt(x,y), cellCenter(cell), open(c,r,dir), distance(a,b) }`（`dir: 0=东, 1=南, 2=西, 3=北`；`walls` 为 `[x0,y0,x1,y1]` 数组）
- **`view.rules`**：完整只读规则常量表

## 禁用项（静态扫描覆盖整份文件，包括注释！）

沙箱静态检查禁止 `import/require/process/eval/Date/performance/setTimeout/setInterval/queueMicrotask/fetch/XMLHttpRequest/WebSocket/localStorage/indexedDB/Worker/globalThis/async/await/Promise/Function/arguments`；**注意：注释里出现这些词也会触发拦截**（`check-bot.mjs` 会报精确行号）。源码上限 65,536 字节。确定性随机请直接调用 `Math.random()`（已由每席独立播种）。

## 沙箱性能与故障阈值

单次 `act` 的 wall-clock 超时是 **50ms**；一场 match 内累计 **> 100 次超时**或 **> 20 次运行错误**会禁用该 bot，并把这场 match 记为技术故障。引擎会把 `view` 与 `maze` helper 以 guest-local 内存对象交给 bot（避免跨 vm realm 的访问悬崖）；即便如此，在并行 `--jobs` 评测下仍建议把单步 `maxMs` 控制在 **< 20ms**（理想 < 5ms）。
