# Bot API — 迷宫坦克动荡（cricket-arena/maze-tanks-1.1.0/ffa）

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

## 观察对象 `view` 字段

- `view.tick`, `view.round`, `view.roundTick`, `view.scores`（各席累计回合胜场数组）
- `view.me`：`{ seat, alive, x, y, heading, dirX, dirY, vx, vy, cooldown, weapon, charges, bulletsOut, gatlingLeft, shellId }`
  - **注意**：朝向字段是 `me.heading`（整数 `0..4095`，对应弧度 `heading * 2*Math.PI / 4096`），**不是** `me.angle`！
- `view.tanks`：4 辆坦克数组（同 `me` 结构）
- `view.shots`：在飞弹药 `{ id, owner, kind, x, y, vx, vy, speed, radius, ttl, bounces, ownerSafe }`
- `view.mines`：已埋地雷 `{ id, owner, x, y, radius, armed, armIn, ttl, ownerSafe }`
- `view.crates`：场上道具箱 `{ id, cell, x, y, weapon }`（weapon ∈ `gatling/laser/frag/missile/mine`）
- `view.maze`：`{ cols, rows, cell, walls, cellAt(x,y), cellCenter(cell), open(c,r,dir), distance(a,b) }`（`dir: 0=东, 1=南, 2=西, 3=北`）
- `view.rules`：完整规则常量（速度、转向角速度 `tankTurn=52`、最大同时子弹 `maxBullets=5`、反弹次数 `bulletBounces=6` 等）

## 禁用项

沙箱静态检查禁止 `import/require/process/eval/Date/performance/setTimeout/fetch/globalThis/async/await/Promise/Function/arguments`；源码上限 65,536 字节。确定性随机请直接调用 `Math.random()`（已由每席独立播种）。
